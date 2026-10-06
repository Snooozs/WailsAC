"use client";

import {
  AlertTriangle,
  Ban,
  Check,
  FileWarning,
  Info,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { useParams } from "next/navigation";
import { useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useConfiguration,
  useLicense,
  useLicenseSettings,
  useUpdateLicenseSettings,
  useUpdatePolicy,
} from "@/lib/queries";
import {
  BETA_DETECTION_TYPES,
  DEFAULT_LEGACY_DETECTION_POLICY,
  DEFAULT_LICENSE_CONFIGURATION,
  NEW_LICENSE_CONFIGURATION,
  UNVERIFIED_DETECTIONS as UNVERIFIED_DETECTION_LIST,
  disableLegacyDetectionsWithEmptyLists,
  LEGACY_LIST_REQUIREMENTS,
  type LegacyDetectionPolicy,
  type LicenseConfiguration,
  type LicenseSettings,
} from "@/lib/types";

const SETTINGS_GROUPS = [
  {
    title: "Discord integration",
    description: "Connect your server to Discord for notifications",
    fields: [
      ["EnableDiscordLogs", "Enable Discord logs", "boolean"],
      ["ShowIpAddress", "Show IP address in logs", "boolean"],
      ["MainWebhook", "Main webhook URL", "string"],
      ["EntitiesWebhook", "Entities webhook URL", "string"],
      ["ExplosionsWebhook", "Explosions webhook URL", "string"],
      ["WeaponsWebhook", "Weapons webhook URL", "string"],
      ["UnbansWebhook", "Unbans webhook URL", "string"],
      ["ConnectionsWebhook", "Connections webhook URL", "string"],
      ["CommunityLogsWebhook", "Community logs webhook URL", "string"],
    ],
  },
  {
    title: "Ban system",
    description: "Configure enforcement and ban duration",
    fields: [
      ["EnableBans", "Persist detection bans (off = kick only)", "boolean"],
      ["BanDuration", "Ban duration (days, 0 = permanent)", "number"],
      ["BanIpAddress", "Ban IP address", "boolean"],
      ["BanMessage", "Ban message", "string"],
      ["LogUnbansToDiscord", "Log unbans to Discord", "boolean"],
    ],
  },
  {
    title: "Connection management",
    description: "Control player connection requirements and logging",
    fields: [
      ["LogConnectionsToDiscord", "Log connections to Discord", "boolean"],
      ["LogConnectionsToConsole", "Log connections to console", "boolean"],
      ["LogOnConnect", "Log player connects", "boolean"],
      ["LogOnDisconnect", "Log player disconnects", "boolean"],
      ["AntiVPN", "Block VPN connections", "boolean"],
      ["AntiXSSInjections", "Block XSS injections", "boolean"],
      ["AntiConnectionDupe", "Block connection duplicates", "boolean"],
      ["AntiSteamBan", "Block VAC-banned Steam accounts", "boolean"],
      ["AntiNewDiscordAccount", "Block newly-created Discord accounts", "boolean"],
      ["RequireDiscord", "Require Discord identifier", "boolean"],
      ["RequireAlphanumericName", "Require alphanumeric names", "boolean"],
    ],
  },
  {
    title: "System settings",
    description: "General server and resource behavior",
    fields: [
      ["WailsConnectionLogs", "Wails Connection Logs", "boolean"],
      ["BanHologram", "Ban hologram", "boolean"],
      ["EnableAntiBackdoors", "Enable anti-backdoors", "boolean"],
      ["StopServerWhenDetected", "Stop server on backdoor detection", "boolean"],
      ["IgnoredScripts", "Ignored scripts (comma separated)", "list"],
      ["ClientLoaderBlacklist", "Auto Clientloader blacklist (comma separated)", "list"],
    ],
  },
] as const;

const CONFIG_TABS: ReadonlyArray<{
  value: string;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "Main", label: "Main", icon: ShieldCheck },
  { value: "Weapons", label: "Weapons", icon: Ban },
  { value: "Entities", label: "Entities", icon: Shield },
  { value: "Explosions", label: "Explosions", icon: ShieldAlert },
  { value: "Premium", label: "Premium", icon: ShieldCheck },
  { value: "Beta", label: "Beta", icon: FileWarning },
  { value: "Settings", label: "Settings", icon: Settings },
];

type ConfigurationSection = {
  category: (typeof CONFIG_TABS)[number]["value"];
  title: string;
  description: string;
  detections?: ReadonlyArray<string>;
  policy?: ReadonlyArray<keyof LegacyDetectionPolicy>;
};

const CONFIGURATION_SECTIONS: ReadonlyArray<ConfigurationSection> = [
  {
    category: "Main",
    title: "Executors Detections",
    description: "Detect and block cheat executors and exploits",
    detections: ["AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4"],
  },
  {
    category: "Main",
    title: "Client Detections",
    description: "Prevent client-side cheats and exploits",
    detections: [
      "AntiLuaMenu", "Teleport", "NoClip", "AntiFrozenNoClip", "AntiMovementStateAbuse", "AntiHeadingNoClip", "AntiNoGround", "AntiFreeCam", "AntiFreeCamInput", "AntiFreeCamLookAway",
      "SpeedHack", "AntiNoRagdoll",
      "AntiSpectate", "Invisible", "AntiSuperJump", "AntiInfiniteStamina",
      "AntiPedModelChange", "AntiChangeOutfit", "AntiNightVisions", "AntiAFKBypass", "AntiInputBox",
      "AntiSoloSession",
    ],
  },
  {
    category: "Main",
    title: "Health Detections",
    description: "Block health and damage manipulation",
    detections: [
      "AntiInfiniteRefill", "AntiOverrideHealthStats", "AntiInvincible",
      "Anti-Invincible V2", "AntiNoCombatDamages",
    ],
    policy: ["ClientReviveEvent"],
  },
  {
    category: "Main",
    title: "Server-side Checks",
    description: "Judged only on the server",
    detections: [
      "AntiReplicatedPlayerFlags", "AntiReplicatedFreeCam", "AntiLongRangeHits",
      "AntiRemoteExplosions", "AntiReplicatedVehicleGodmode", "AntiRemoteSpawn", "AntiRemoteKill",
      "AntiStateBagCrash", "AntiRemoteVehicleControl", "AntiVehicleTelekinesis", "AntiVehicleHijack", "RestoreHijackedVehicles", "AntiPedClipping", "AntiTaskSpam", "AntiSelfRevive", "AntiRemoteDetonation",
      "AntiFrameworkSpawnAbuse", "AntiSlowNoClip", "AntiBlinkTeleport", "AntiReplicatedFastRun",
      "AntiReplicatedInvisible", "AntiAttachToPlayer",
    ],
  },
  {
    category: "Main",
    title: "Anti-Spoof",
    description: "Catch cheats that fake what the anticheat sees",
    detections: [
      "AntiNativeSpoof", "AntiTelemetrySpoof", "AntiSkipStateSpoof", "AntiVehicleStateSpoof",
      "AntiDeathStateSpoof", "AntiSwimStateSpoof", "AntiModelStateSpoof", "AntiAttachStateSpoof",
      "AntiWeaponSpoof", "AntiEventBlock", "AntiNativeHookSpoof",
    ],
  },
  {
    category: "Main",
    title: "Events Detections",
    description: "Protect against event triggering exploits",
    policy: ["IgnoredEvents"],
  },
  {
    category: "Main",
    title: "Misc Detections",
    description: "Resource, task and voice protection",
    detections: [
      "AntiResourceStop", "AntiResourceInjection", "AntiMonitorInjection", "AntiCodeInjection",
      "AntiExecutorApi", "AntiThreadInjection", "AntiTxAdminSpoof", "AntiDevTools",
      "AntiClearTasks", "AntiBurnPlayer", "AntiVoiceExploits", "ForcedAnimationBlock",
    ],
    policy: ["BlackListedAnimations"],
  },
  {
    category: "Weapons",
    title: "Weapons Detections",
    description: "Control weapon spawning and management",
    detections: [
      "AntiWeaponSpawner", "GiveWeapon", "AntiRemoveWeapons", "AntiSpoofedBullets",
      "AntiKill", "AntiIllegalHits", "AntiAimlessHits", "AntiWallHits", "WeaponBlacklist",
    ],
    policy: ["AddonWeapons", "BlackListedWeapons"],
  },
  {
    category: "Weapons",
    title: "Weapons Cheats",
    description: "Prevent weapon property and combat manipulation",
    detections: [
      "AimBot", "AntiWeaponComponentModifier", "AntiWeaponDamagesModifier",
      "AntiAmmoCheating", "AntiAmmoGive", "InfiniteAmmo", "AntiNoReload", "ExplosiveBullets",
      "AntiSuperPunch", "AntiHitboxModifier", "AntiNoRecoil",
    ],
  },
  {
    category: "Weapons",
    title: "Projectiles",
    description: "Manage projectile usage and limitations",
    detections: ["ProjectileWhitelist", "ProjectileLimiter"],
    policy: [
      "WhiteListedProjectiles", "ProjectilesLimitIn5Seconds", "ProjectileWindowMs",
      "LogProjectileSpawnsToConsole",
    ],
  },
  {
    category: "Entities",
    title: "Vehicles Detections",
    description: "Control vehicle spawning and manipulation",
    detections: [
      "SpawnVehicle", "SpawnVehicleAI", "AntiSpawnIsolatedVehicles", "VehicleBlacklist",
      "VehicleWhitelist", "VehicleLimiter", "AntiThrowVehicles", "AntiTeleportInVehicle",
      "AntiVehicleModifications", "AntiVehiclePlateChanger",
      "AntiVehicleRepair", "AntiVehicleGodmode", "AntiVehicleFuel",
      "AntiVehicleParachute", "AntiBulletproofTires", "AntiRainbowVehicle",
    ],
    policy: [
      "BlackListedVehicles", "WhiteListedVehicles", "VehiclesLimitIn5Seconds",
      "VehicleWindowMs", "LogVehicleSpawnsToConsole", "NoCarKill", "DeleteVehicleOnDestroy",
    ],
  },
  {
    category: "Entities",
    title: "Peds Detections",
    description: "Manage ped spawning and limitations",
    detections: ["SpawnPed", "SpawnPedAI", "PedBlacklist", "PedWhitelist", "PedLimiter"],
    policy: [
      "BlackListedPeds", "WhiteListedPeds", "PedsLimitIn5Seconds", "PedWindowMs",
      "DisableNPCPopulation", "LogPedSpawnsToConsole",
    ],
  },
  {
    category: "Entities",
    title: "Objects Detections",
    description: "Control object spawning and management",
    detections: [
      "SpawnObject", "ObjectBlacklist", "ObjectWhitelist", "ObjectLimiter", "AntiPickupSpawn",
    ],
    policy: [
      "BlackListedObjects", "WhiteListedObjects", "ObjectsLimitIn5Seconds", "ObjectWindowMs",
      "LogObjectSpawnsToConsole",
    ],
  },
  {
    category: "Explosions",
    title: "Explosions Detections",
    description: "Manage explosion detection and prevention",
    detections: [
      "SpawnExplosion", "ExplosionBlacklist", "InvisibleExplosion", "InaudibleExplosion",
      "ExplosionLimiter",
    ],
    policy: [
      "BlackListedExplosions", "ExplosionsLimitIn5Seconds", "ExplosionWindowMs",
      "CancelAllExplosions", "CancelAllFires", "LogExplosionSpawnsToConsole",
    ],
  },
  {
    category: "Explosions",
    title: "Particles Detections",
    description: "Control particle effects and limitations",
    detections: ["SpawnParticle", "ParticleWhitelist", "AttachedParticle", "ParticleScale"],
    policy: ["WhiteListedParticles", "MaxParticleScale", "LogParticleSpawnsToConsole"],
  },
  {
    category: "Premium",
    title: "Premium Features",
    description: "Advanced protection features",
    detections: [
      "AntiRequestControl", "AntiSoundExploits", "AntiRagdollExploit", "AntiBombVehicles",
      "AntiNetEventAbuse", "AntiPedTaskHijack", "AntiForeignNetEvents",
    ],
  },
  {
    category: "Beta",
    title: "Experimental Features",
    description: "Beta features under controlled rollout",
    detections: ["SilentAim", "Magneto", "AntiAttachVehicles"],
  },
  {
    category: "Beta",
    title: "Legacy Special Paths",
    description: "Unconventional payload and disconnect signatures",
    detections: ["SuspiciousDropReason", "AntiPlayerCrasher", "ChatCrashPayload", "StateBagCrashPayload"],
    policy: ["SuspiciousDropReasons", "ChatPayloadFragments"],
  },
];

const CONFIGURATION_CATEGORY_ICONS: Record<string, LucideIcon> = Object.fromEntries(
  CONFIG_TABS.map(({ value, icon }) => [value, icon]),
) as Record<string, LucideIcon>;

const SETTINGS_DEFAULTS: Readonly<Record<string, string | number | boolean | string[]>> = Object.freeze({
  WailsConnectionLogs: true,
  BanHologram: true,
  EnableDiscordLogs: false,
  ShowIpAddress: true,
  MainWebhook: "",
  EntitiesWebhook: "",
  ExplosionsWebhook: "",
  WeaponsWebhook: "",
  UnbansWebhook: "",
  ConnectionsWebhook: "",
  CommunityLogsWebhook: "",
  EnableBans: true,
  TeleportDetectionThreshold: 2,
  BanDuration: 0,
  BanIpAddress: false,
  BanMessage: "You have been banned from this server.",
  LogUnbansToDiscord: false,
  LogConnectionsToDiscord: false,
  LogConnectionsToConsole: true,
  LogOnConnect: true,
  LogOnDisconnect: true,
  AntiVPN: true,
  AntiXSSInjections: true,
  AntiConnectionDupe: true,
  AntiSteamBan: false,
  AntiNewDiscordAccount: false,
  RequireDiscord: false,
  RequireAlphanumericName: false,
  EnableAntiBackdoors: true,
  StopServerWhenDetected: false,
  AutoClientLoader: false,
  IgnoredScripts: [],
  ClientLoaderBlacklist: [],
});

type AutoClientLoaderAcknowledgements = {
  beta: boolean;
  backup: boolean;
  responsibility: boolean;
  reporting: boolean;
};

const emptyAutoClientLoaderAcknowledgements = (): AutoClientLoaderAcknowledgements => ({
  beta: false,
  backup: false,
  responsibility: false,
  reporting: false,
});

function withDefaults(configuration: LicenseConfiguration): LicenseConfiguration {
  const supportedConfiguration = Object.fromEntries(
    Object.entries(configuration).filter(([key]) =>
      Object.prototype.hasOwnProperty.call(DEFAULT_LICENSE_CONFIGURATION, key)
    )
  );
  return { ...DEFAULT_LICENSE_CONFIGURATION, ...supportedConfiguration };
}

function humanize(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const DETECTION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  NoClip: "NoClip",
  AntiFreeCam: "Anti FreeCam",
  AntiFreeCamInput: "Anti FreeCam (Movement Keys)",
  AntiFreeCamLookAway: "Anti FreeCam (Look-Away)",
  AntiInternalCheatV1: "Anti Internal Cheat (Mouse Click)",
  AntiInternalCheatV3: "Anti Internal Cheat (Mouse Move)",
  AntiInternalCheatV4: "Anti Internal Cheat (Cursor Probe)",
  SpeedHack: "Anti SpeedHack",
  AimBot: "Aimbot",
  AntiPlayerCrasher: "Anti-Player Crasher",
  AntiSoloSession: "Anti-Solo Session",
  AntiVehicleModifications: "Anti-Vehicle Modifications",
  AntiReplicatedPlayerFlags: "Anti Godmode & Super Jump",
  AntiReplicatedFreeCam: "Anti Freecam (Server)",
  AntiLongRangeHits: "Anti Long-Range Hits",
  AntiIllegalHits: "Anti Illegal Hits",
  AntiAimlessHits: "Anti Aimless Hits",
  AntiWallHits: "Anti Wall Hits",
  AntiVehicleHijack: "Anti Vehicle Hijack",
  RestoreHijackedVehicles: "Restore Hijacked Vehicles",
  AntiPedClipping: "Anti Ped Clipping",
  AntiRemoteExplosions: "Anti Remote Explosions",
  AntiReplicatedVehicleGodmode: "Anti Vehicle Godmode",
  AntiNativeSpoof: "Anti Native Spoof",
  AntiTelemetrySpoof: "Anti Camera Spoof",
  AntiSkipStateSpoof: "Anti Cutscene Spoof",
  AntiVehicleStateSpoof: "Anti Vehicle Spoof",
  AntiDeathStateSpoof: "Anti Death Spoof",
  AntiSwimStateSpoof: "Anti Swim Spoof",
  AntiModelStateSpoof: "Anti Model Spoof",
  AntiAttachStateSpoof: "Anti Attach Spoof",
});

function detectionLabel(value: string) {
  return DETECTION_LABELS[value] ?? humanize(value);
}

/**
 * Only switches that reconfigure the FXServer for everyone carry an inline line and the
 * "Server-wide" badge. Everything else stays in the info hint, so the list stays readable.
 */
const DETECTION_WARNINGS: Readonly<Record<string, string>> = Object.freeze({
  AntiRequestControl: "Sets sv_filterRequestControl=4 and disables networked entity state bags.",
  AntiSoundExploits: "Disables networked sounds.",
  AntiBombVehicles: "Disables networked phone explosions.",
  AntiRagdollExploit: "Blocks ragdoll requests until the next restart.",
  AntiPickupSpawn: "Blocks pickup reward events until the next restart.",
  AntiPedTaskHijack: "Blocks ped sequence tasks until the next restart.",
  AntiNetEventAbuse: "Blocks four engine events until the next restart.",
});

/** Not yet run on a live server: shown as a small Beta badge instead of a paragraph. The list is
 * shared with the license defaults, which start these off. */
const UNVERIFIED_DETECTIONS = new Set<string>(UNVERIFIED_DETECTION_LIST);

function detectionWarning(key: string) {
  return DETECTION_WARNINGS[key];
}

function optionDescription(key: string) {
  if (key === "AntiWeaponSpawner") {
    return "Detects spawned weapons. Change the weapon lists while the server is empty.";
  }
  if (key === "SpawnVehicle" || key === "SpawnObject" || key === "SpawnPed") {
    return "Only for servers that spawn every vehicle, prop and ped on the server. Entities a script creates on the client (for example ESX.Game.SpawnVehicle in a garage) are cancelled and the player is banned, so leave this off if your garages or shops spawn on the client.";
  }
  if (key === "AntiLuaMenu") {
    return "Detects known cheat-menu texture dictionaries that stay loaded across repeated checks. Legitimate baseline, installed-script exceptions and your exact-name whitelist are excluded.";
  }
  if (key === "AntiVehicleModifications") {
    return "Checks the driver's vehicle for excessive speed above the model maximum or excessive acceleration. The pencil adjusts only the speed margin; acceleration and existing driving-safety checks stay unchanged.";
  }
  if (key === "AntiReplicatedPlayerFlags") {
    return "Detects godmode, super jump and damage boosts.";
  }
  if (key === "AntiReplicatedFreeCam") {
    return "Detects a freecam far away from the player. Put staff in a bypass group.";
  }
  if (key === "AntiLongRangeHits") {
    return "Detects hits from further away than the weapon can shoot.";
  }
  if (key === "AntiRemoteSpawn") {
    return "Detects vehicles, peds and objects spawned next to another player from far away (vehicle rain, spawn on player). The spawn is always blocked; bans need three separate bursts. Trains are only blocked, never banned; a metro script whose host is far away can lose a train at a station.";
  }
  if (key === "AntiRemoteKill") {
    return "Detects kill-player menus: bullets with impossible damage, vehicle weapons fired on foot, bullets credited to another player and hits far off a steady camera. The hit is always blocked.";
  }
  if (key === "AntiIllegalHits") {
    return "Blocks and bans hits a shooter cannot make: 4 kills in 3s, hits while dead, ragdolled or invisible, from another routing bucket, from over 600m, over 25 hits per second, or shots with empty hands. Servers with a raised culling radius or faster custom weapons keep it off.";
  }
  if (key === "AntiAimlessHits") {
    return "Blocks and bans hits without aiming: not aiming, behind the shooter's back, the camera pointing at sky or ground, or 17 of 20 hits at range to the head. Aim-assist lock-on and hip fire are not verified yet; test on staging.";
  }
  if (key === "AntiWallHits") {
    return "Reports bullet hits on players when the map blocks every line of sight from the shooter's head and gun. Thin walls some bullets pass can trip it; test on staging.";
  }
  if (key === "AntiMonitorInjection") {
    return "Detects vehicles, peds and objects created by the txAdmin monitor resource, where cheat menus inject their code, and events such as revives triggered from there. txAdmin itself spawns server-side.";
  }
  if (key === "AntiCodeInjection") {
    return "Detects spawn, explosion, bullet, weapon, teleport, model, heal, entity-control and godmode natives called by code injected into an instrumented resource instead of by its own files. Resources that load their own code under unusual names can trip it; test on staging.";
  }
  if (key === "AntiTxAdminSpoof") {
    return "Detects txAdmin noclip, godmode, heal, teleport and vehicle fix that a cheat menu triggers itself instead of txAdmin sending them after its permission check.";
  }
  if (key === "AntiFrozenNoClip") {
    return "Detects noclip menus that freeze the player and move them every frame: a frozen player that keeps moving on three samples in a row. Put staff who use a noclip in a bypass group.";
  }
  if (key === "AntiChangeOutfit") {
    return "Restores a player's clothing and bans them when it changes without any instrumented resource asking for it (a menu's \"change outfit\"). It judges only while every resource with client code is integrated by the installer; a C# or ignored resource pauses it. Not yet measured on a live server: a clothing script the installer cannot see would be banned, so test it first. Put staff who use an outfit menu in a bypass group.";
  }
  if (key === "AntiMovementStateAbuse") {
    return "Bans a player whose \"legitimate movement\" state never ends: jumping for 4+ seconds in mid-air, falling for 20+ seconds without a parachute, a moving ragdoll for 15+ seconds, climbing for 20+ seconds. Those states excuse the NoClip checks, so holding one is a way around them. Limits are estimates, not yet measured on a live server.";
  }
  if (key === "AntiHeadingNoClip") {
    return "Detects noclip menus that point the player along the camera: a player who is not walking, aiming or swimming whose heading turns together with the camera and stays within 0.6 degrees of it on three samples in a row. Not yet measured on a live server; put staff who use a noclip in a bypass group.";
  }
  if (key === "AntiNoGround") {
    return "Detects a player with no ground (map, vehicle or object collision) within 20 metres below them on two samples in a row. Skipped while falling, swimming, climbing, under a parachute, carried, frozen or while collision is still loading. Not yet measured on a live server; a player standing on something that has no collision would be banned, so test it first.";
  }
  if (key === "AntiStateBagCrash") {
    return "Detects oversized replicated state bags a player writes to crash nearby players (progress props, attach objects, emote particles). The value is cleared before the ban.";
  }
  if (key === "AntiRemoteVehicleControl") {
    return "Detects \"ram player\": an empty vehicle controlled by a player far away, driven at someone else. The vehicle is deleted at once; the second one bans.";
  }
  if (key === "AntiVehicleTelekinesis") {
    return "Detects menus that grab existing cars and throw, drag or pull them (Hulk, Physics Gun, Black Hole): an empty car launched faster than physics allows, or moved without any velocity. The car is put back where it was parked and the player banned on the first one; crashes and explosions are excluded.";
  }
  if (key === "AntiVehicleHijack") {
    return "Detects menus that steal or delete another player's car: a warp from foot into someone else's car, holding control of a car another player drives or an empty one far away next to them, and removing a car another player just sat in from far away. Friends sharing a car and scripts that seat players into other players' cars are not verified yet; test on staging.";
  }
  if (key === "RestoreHijackedVehicles") {
    return "Needs Anti Vehicle Hijack. Recreates a hijacked car that was deleted, with its model, position, plate and colours, and puts its last driver back in. Tuning and damage are lost.";
  }
  if (key === "AntiPedClipping") {
    return "Detects a player who puts their ped inside another player's so the other one is thrown away (bugging into a player): the thrown player leaves their spot faster than anyone runs and ragdolls while the clipper stands in it. The second one within a minute bans, and the thrown players are put back. Carry, cuff and drag scripts, spawn points, respawns and elevators are excluded.";
  }
  if (key === "AntiTaskSpam") {
    return "Detects menus that start and stop an animation many times a second to lag nearby players (\"Lag Players\"): sixteen task changes within ten seconds ban.";
  }
  if (key === "AntiSelfRevive") {
    return "Detects a dead player coming back to life with no revive from a script, txAdmin or the server (menu \"Revive\"). Only judges once this server has shown a script revive in the last 7 days, so an escrowed ambulance script is never judged.";
  }
  if (key === "AntiRemoteDetonation") {
    return "Detects grenades, sticky bombs, molotovs and mines exploding next to a player, set off by someone far away who never threw one there. A sticky bomb stuck to a car that then drove off can trip it.";
  }
  if (key === "AntiFrameworkSpawnAbuse") {
    return "Detects abuse of the ESX and QBCore vehicle spawn callbacks to drop vehicles on other players from far away.";
  }
  if (key === "AntiSlowNoClip") {
    return "Detects slow noclip on the server: a frozen or collision-less ped that keeps moving on two consecutive one-second samples. Scripts that freeze the player and move them by coordinates must be instrumented.";
  }
  if (key === "AntiBlinkTeleport") {
    return "Detects teleporting to another player and straight back within seconds (kick from vehicle, launch player, steal vehicle). Resources that teleport in and out quickly must be instrumented; two round trips in two minutes ban.";
  }
  if (key === "AntiReplicatedFastRun") {
    return "Detects running faster than 11.5 m/s on foot for four seconds (fast run, move-rate menus), or faster than 9.5 m/s when no instrumented script set a sprint multiplier. Escrowed drug scripts can trip the lower band. Falling, ragdolls and standing on moving vehicles are excluded.";
  }
  if (key === "AntiReplicatedInvisible") {
    return "Detects players who move on foot, or ride another player, while invisible for five seconds. Put staff who use a noclip or txAdmin tools in a bypass group.";
  }
  if (key === "AntiAttachToPlayer") {
    return "Detects props, peds and vehicles a player spawns and attaches to another player (cages, objects on the head, cars on players). The entities are deleted; a vehicle or a second entity bans.";
  }
  if (key === "AntiExecutorApi") {
    return "Detects the Macho executor's API (MachoHookNative, MachoInjectResource and so on) in the Wails runtime, in an instrumented resource or in injected code. No legitimate script defines these names.";
  }
  if (key === "AntiThreadInjection") {
    return "Detects a thread started by code injected into an instrumented resource, before the payload does anything. Resources that load their own code under unusual names can trip it; test on staging.";
  }
  if (key === "AntiNativeHookSpoof") {
    return "Detects executor hooks that lie to every script at once: speed that reads zero while the player moves, or a player missing the fists every ped always has. Menus install these the moment they load.";
  }
  if (key === "AntiEventBlock") {
    return "Detects menus that switch off game event delivery (gameEventTriggered) before a silent kill: Wails sends itself a probe every 10-20 seconds, three lost in a row report.";
  }
  if (key === "AntiWeaponSpoof") {
    return "Detects menus that make the anticheat see empty hands: the player reports no weapon while the server sees one held for six seconds.";
  }
  if (key === "AntiRemoteExplosions") {
    return "Detects explosions set off next to players from far away.";
  }
  if (key === "AntiReplicatedVehicleGodmode") {
    return "Detects vehicles that take hits without damage.";
  }
  if (key === "AntiSkipStateSpoof") {
    return "Detects a faked cutscene or spectate mode.";
  }
  if (key === "AntiVehicleStateSpoof") {
    return "Detects faking being in a vehicle.";
  }
  if (key === "AntiDeathStateSpoof") {
    return "Detects faking being dead.";
  }
  if (key === "AntiSwimStateSpoof") {
    return "Detects faking swimming.";
  }
  if (key === "AntiModelStateSpoof") {
    return "Detects a faked player model.";
  }
  if (key === "AntiAttachStateSpoof") {
    return "Detects faking being attached to something.";
  }
  if (key === "AntiNativeSpoof") {
    return "Detects cheats that fake game values for the anticheat.";
  }
  if (key === "AntiTelemetrySpoof") {
    return "Detects a faked camera.";
  }
  if (key === "AntiPedTaskHijack") {
    return "Detects players controlling other players or NPCs.";
  }
  if (key === "AntiForeignNetEvents") {
    return "Detects players controlling someone else's vehicle.";
  }
  if (key === "AntiBurnPlayer") {
    return "Bans a player who repeatedly ignites another player's ped with a fire event without owning it.";
  }
  if (key === "AntiNetEventAbuse") {
    return "Blocks net events only cheats send.";
  }
  if (key === "SpawnVehicleAI" || key === "SpawnPedAI") {
    return "Cancels released (population type 5) entities that carry a menu-spawn signature. Prevention only: the evidence is replicated engine state, so this path never issues a permanent ban.";
  }
  if (key === "AntiThrowVehicles") {
    return "Bans a player whose empty, attributed vehicle accelerates impossibly over four samples, or is created already travelling at an impossible speed.";
  }
  if (key === "VehicleBlacklist") {
    return "Rejects blacklisted vehicle models, including a vehicle that is released immediately after creation to step around the check.";
  }
  if (key === "DevMode") {
    return "Prints the resource's full diagnostic output to the server console and forwards it to the staff log stream. Leave off for normal operation.";
  }
  if (key === "AutoUpdate") {
    return "Lets the resource pull and activate a newer signed release at boot, restarting itself once. Off keeps the deployed build until it is replaced by hand.";
  }
  if (key === "AutoClientLoader") {
    return "Loads compatible Lua client scripts through Wails after protected client initialization.";
  }
  if (key === "WailsConnectionLogs") {
    return "Shows the Wails connection notification at the top of the player's screen when joining. Enabled by default. Turning it off only hides this NUI message; protection and connection logs are unchanged. Requires Wails 0.2.49 or newer.";
  }
  if (key === "BanHologram") {
    return "Shows a floating Wails logo and \"banned by our anticheat\" text over a banned player to everyone within 60 m. Enabled by default. Turning it off only hides this effect; bans are unchanged. Requires Wails 0.4.26 or newer.";
  }
  if (key === "AntiFreeCam") {
    return "Detects detached or contradictory camera views. The pencil lets you exempt exact resource:camera-type pairs while their registered camera is rendering. Requires the Wails Lua/JS integration in that resource; other detections remain active.";
  }
  if (key === "AntiFreeCamInput") {
    return "Bans within about a second when the camera flies with the movement keys while the player stands still. Cameras created by resources with the Wails integration are exempt; while any client resource lacks it (escrow, ignored), an unattributed script camera also has to be outside the Anti FreeCam distance. Resource freecams (house decorating, photo mode) in such resources beyond that distance need a bypass group or the integration.";
  }
  if (key === "AntiFreeCamLookAway") {
    return "Bans within about a second when the game camera faces away from the player (the player behind the camera and off screen). First person, aiming scopes, cinematic and hint cameras and passenger or turret seats are skipped, as are resource cameras and the two seconds after one.";
  }
  if (key === "AntiInternalCheatV1") {
    return "Detects cheat overlays and internal cheat menus (mouse clicks).";
  }
  if (key === "AntiInternalCheatV3") {
    return "Detects cheat overlays and internal cheat menus (mouse movement).";
  }
  if (key === "AntiInternalCheatV4") {
    return "Detects cheat overlays and internal cheat menus that block mouse input.";
  }
  if (key === "AntiPlayerCrasher") {
    return "Detects major player-crashing methods used by cheaters.";
  }
  if (key === "AntiSoloSession") {
    return "Detects players entering tutorial sessions without a server-authorized exception.";
  }
  if (key.endsWith("WindowMs")) return "Rolling observation window in milliseconds.";
  if (key.endsWith("LimitIn5Seconds")) return "Maximum allowed actions inside the configured window.";
  if (key === "WhiteListedVehicles" || key === "WhiteListedPeds"
    || key === "WhiteListedObjects" || key === "WhiteListedParticles") {
    // Ships empty on purpose: only this server knows which models it legitimately spawns, and
    // guessing on the owner's behalf would turn the switch into a false-ban generator.
    return "Accepted models. Ships empty because only your own server knows what it legitimately spawns, so fill it with the models your scripts actually use before turning the matching detection on. Model names and raw hashes both work.";
  }
  if (key.startsWith("BlackListed")) return "Configured values that are rejected by the matching detection. Model names and raw hashes both work.";
  if (key.startsWith("WhiteListed")) return "Configured values accepted by the matching detection. Model names and raw hashes both work.";
  return `Controls ${humanize(key).toLowerCase()}.`;
}

function matchesQuery(query: string, ...values: Array<string | undefined>) {
  const normalized = query.trim().toLowerCase();
  return normalized.length === 0 || values.some((value) => value?.toLowerCase().includes(normalized));
}

function InfoHint({ label, description }: { label: string; description: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" aria-label={`More information about ${label}`} className="grid size-5 place-items-center" />}
      >
        <Info className="size-3.5 text-muted-foreground" />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{description}</TooltipContent>
    </Tooltip>
  );
}

function SectionCard({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description: string;
  icon: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <Card className="break-inside-avoid">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Icon className="size-5 text-primary" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-hidden rounded-md border border-border/70">{children}</div>
      </CardContent>
    </Card>
  );
}

function BooleanOption({
  id,
  label,
  description,
  checked,
  beta = false,
  warning,
  details,
  onCheckedChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  beta?: boolean;
  /**
   * Rendered inline rather than inside the InfoHint. These are the switches that change the whole
   * FXServer rather than one player's enforcement, so the consequence has to be readable without
   * hovering anything.
   */
  warning?: string;
  details?: ReactNode;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border/70 px-3 py-2 last:border-b-0 hover:bg-muted/30">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <Label htmlFor={id} className="truncate font-medium">
            {label}
          </Label>
          {beta ? <Badge variant="secondary" className="text-[10px]">Beta</Badge> : null}
          {warning ? (
            <Badge variant="outline" className="border-amber-500/50 text-[10px] text-amber-500">
              Server-wide
            </Badge>
          ) : null}
          <InfoHint label={label} description={description} />
          {details}
        </div>
        {warning ? (
          <p className="text-xs leading-snug text-amber-500/90">{warning}</p>
        ) : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

function ListOptionEditor({
  id,
  label,
  description,
  values,
  numberList,
  textureNames = false,
  cameraNames = false,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  values: Array<string | number>;
  numberList: boolean;
  textureNames?: boolean;
  cameraNames?: boolean;
  onChange: (values: Array<string | number>) => void;
}) {
  const [newItem, setNewItem] = useState("");
  const maxItems = 512;

  const addItems = (rawItems: string[]) => {
    const existing = new Set(values.map((value) => String(value).toLowerCase()));
    const additions: Array<string | number> = [];
    for (const rawItem of rawItems) {
      if (values.length + additions.length >= maxItems) break;
      const trimmed = rawItem.trim();
      if (!trimmed || trimmed.length > 128) continue;
      if (textureNames && !/^[a-zA-Z0-9_.:/-]+$/.test(trimmed)) continue;
      if (cameraNames && !/^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_]+$/.test(trimmed)) continue;
      const value = numberList ? Number(trimmed) : textureNames || cameraNames ? trimmed.toLowerCase() : trimmed;
      if (numberList && (!Number.isSafeInteger(value) || Number(value) < -2_147_483_648 || Number(value) > 4_294_967_295)) {
        continue;
      }
      const identity = String(value).toLowerCase();
      if (existing.has(identity)) continue;
      existing.add(identity);
      additions.push(value);
    }
    if (additions.length === 0) {
      if (rawItems.some((item) => item.trim())) toast.error(`No valid ${numberList ? "integer" : "list"} entries were added.`);
      return;
    }
    onChange([...values, ...additions]);
    setNewItem("");
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    const entries = pasted.split(/[,\n\r]+/).map((entry) => entry.trim()).filter(Boolean);
    if (entries.length <= 1) return;
    event.preventDefault();
    addItems(entries);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    addItems([newItem]);
  };

  return (
    <div className="border-b border-border/70 last:border-b-0">
      <div className="flex items-center gap-2 px-3 pt-3">
        <Label htmlFor={id} className="font-medium">{label}</Label>
        <InfoHint label={label} description={description} />
      </div>
      <div className="space-y-2 p-3">
        <div className={textureNames || cameraNames ? "flex flex-wrap gap-2" : "flex flex-col gap-2 sm:flex-row"}>
          <Input
            id={id}
            value={newItem}
            onChange={(event) => setNewItem(event.target.value)}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            placeholder={cameraNames ? "resource:CAMERA_TYPE" : textureNames ? "Exact texture name, e.g. commonmenu" : "Add a model name or hash, or paste a comma/newline separated list..."}
            className="flex-1"
          />
          <Button type="button" variant="outline" size="sm" onClick={() => addItems([newItem])}>Add</Button>
          <Button type="button" variant="outline" size="sm" disabled={values.length === 0} onClick={() => onChange([])}>Clear All</Button>
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{values.length} / {maxItems} items</span>
          <span>{values.reduce<number>((total, value) => total + String(value).length, 0).toLocaleString()} characters</span>
        </div>
        <div className="flex max-h-40 min-h-8 flex-wrap gap-2 overflow-y-auto p-1">
          {values.length === 0 ? (
            <span className="text-sm italic text-muted-foreground">No items added</span>
          ) : values.map((value, index) => (
            <Badge key={`${String(value)}-${index}`} variant="secondary" className="flex items-center gap-1 px-2 py-1">
              {String(value)}
              <button
                type="button"
                aria-label={`Remove ${String(value)}`}
                className="ml-1 rounded-full hover:bg-muted"
                onClick={() => onChange(values.filter((_, valueIndex) => valueIndex !== index))}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function ConfigurationPage() {
  const params = useParams<{ serverId: string }>();
  const { data: configuration, isLoading: configurationLoading } = useConfiguration(params.serverId);
  const { data: license, isLoading: licenseLoading } = useLicense(params.serverId);
  const { data: settings, isLoading: settingsLoading } = useLicenseSettings(params.serverId);
  const updateSettings = useUpdateLicenseSettings(params.serverId);
  const updatePolicy = useUpdatePolicy(params.serverId);
  const [activeTab, setActiveTab] = useState("Main");
  const [searchQuery, setSearchQuery] = useState("");
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverIp, setServerIp] = useState<string | null>(null);
  const [appealDiscordUrl, setAppealDiscordUrl] = useState<string | null>(null);
  const [autoClientLoaderDialogOpen, setAutoClientLoaderDialogOpen] = useState(false);
  const [autoClientLoaderAcknowledgements, setAutoClientLoaderAcknowledgements] =
    useState<AutoClientLoaderAcknowledgements>(emptyAutoClientLoaderAcknowledgements);
  const [draft, setDraft] = useState<{ licenseId: string; values: LicenseConfiguration }>({
    licenseId: params.serverId,
    values: {},
  });
  const [settingsDraft, setSettingsDraft] = useState<Record<string, unknown>>({});
  const [legacyPolicyDraft, setLegacyPolicyDraft] = useState<Partial<LegacyDetectionPolicy>>({});

  const draftValues = draft.licenseId === params.serverId ? draft.values : {};
  const rawState = { ...(configuration ? withDefaults(configuration) : {}), ...draftValues };
  const mergedSettings = { ...(settings ?? {}), ...settingsDraft };
  const storedLegacyPolicy = settings?.LegacyDetectionPolicy as LegacyDetectionPolicy | undefined;
  const legacyPolicy = {
    ...DEFAULT_LEGACY_DETECTION_POLICY,
    ...(storedLegacyPolicy ?? {}),
    ...legacyPolicyDraft,
  } as LegacyDetectionPolicy;
  const legacyRepair = disableLegacyDetectionsWithEmptyLists(rawState, legacyPolicy);
  const state = legacyRepair.configuration as LicenseConfiguration;
  const isLoading = configurationLoading || licenseLoading || settingsLoading;
  const isSaving = updateSettings.isPending || updatePolicy.isPending;
  const hasServerChanges = serverName !== null || serverIp !== null || appealDiscordUrl !== null;
  const hasPolicyChanges = Object.keys(draftValues).length > 0
    || Object.keys(settingsDraft).length > 0
    || Object.keys(legacyPolicyDraft).length > 0
    || legacyRepair.disabled.length > 0;
  const hasPendingChanges = hasServerChanges
    || hasPolicyChanges;

  const setSetting = (key: string, type: string, value: string | boolean) => {
    let next: unknown = value;
    if (type === "number") next = value === "" ? 0 : Number(value);
    if (type === "list") next = String(value).split(",").map((item) => item.trim()).filter(Boolean);
    setSettingsDraft((current) => ({ ...current, [key]: next }));
  };

  const setAutoClientLoader = (checked: boolean) => {
    if (checked) {
      setAutoClientLoaderAcknowledgements(emptyAutoClientLoaderAcknowledgements());
      setAutoClientLoaderDialogOpen(true);
      return;
    }
    setSetting("AutoClientLoader", "boolean", false);
  };

  const allAutoClientLoaderWarningsAccepted = Object.values(autoClientLoaderAcknowledgements)
    .every(Boolean);

  const setAutoClientLoaderAcknowledgement = (
    key: keyof AutoClientLoaderAcknowledgements,
    checked: boolean,
  ) => {
    setAutoClientLoaderAcknowledgements((current) => ({ ...current, [key]: checked }));
  };

  const setAutoClientLoaderDialogState = (open: boolean) => {
    setAutoClientLoaderDialogOpen(open);
    if (!open) setAutoClientLoaderAcknowledgements(emptyAutoClientLoaderAcknowledgements());
  };

  const confirmAutoClientLoader = () => {
    if (!allAutoClientLoaderWarningsAccepted) return;
    setSetting("AutoClientLoader", "boolean", true);
    setAutoClientLoaderDialogState(false);
  };

  const setLegacyPolicyValue = (key: keyof LegacyDetectionPolicy, raw: string | boolean) => {
    const template = DEFAULT_LEGACY_DETECTION_POLICY[key];
    let value: LegacyDetectionPolicy[keyof LegacyDetectionPolicy];
    if (typeof template === "boolean") {
      value = Boolean(raw);
    } else if (typeof template === "number") {
      const minimum = key.endsWith("LimitIn5Seconds") || key.endsWith("WindowMs") ? 1 : 0;
      value = key === "VehicleSpeedToleranceKmh"
        ? raw === "" ? -1 : Number(raw)
        : Math.max(minimum, Number(raw) || minimum);
    } else if (Array.isArray(template)) {
      const entries = String(raw).split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean);
      value = (template.length > 0 && typeof template[0] === "number"
        ? entries.map(Number).filter(Number.isSafeInteger)
        : entries) as LegacyDetectionPolicy[keyof LegacyDetectionPolicy];
    } else {
      value = String(raw).slice(0, 256);
    }
    setLegacyPolicyDraft((current) => ({ ...current, [key]: value }));
  };

  const setLegacyPolicyList = (key: keyof LegacyDetectionPolicy, value: Array<string | number>) => {
    setLegacyPolicyDraft((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const setDetection = (item: string, checked: boolean) => {
    const requiredList = LEGACY_LIST_REQUIREMENTS.find(([toggle]) => toggle === item)?.[1];
    if (checked && requiredList) {
      const entries = legacyPolicy[requiredList];
      if (!Array.isArray(entries) || entries.length === 0) {
        toast.error(`${humanize(item)} needs at least one entry in ${humanize(requiredList)}.`);
        const policySection = CONFIGURATION_SECTIONS.find((section) => section.policy?.includes(requiredList));
        if (policySection) setActiveTab(policySection.category);
        return;
      }
    }
    setDraft((current) => ({
      licenseId: params.serverId,
      values: {
        ...(current.licenseId === params.serverId ? current.values : {}),
        [item]: checked,
      },
    }));
  };

  const cancelChanges = () => {
    setDraft({ licenseId: params.serverId, values: {} });
    setSettingsDraft({});
    setLegacyPolicyDraft({});
    setServerName(null);
    setServerIp(null);
    setAppealDiscordUrl(null);
  };

  const resetToDefaults = () => {
    setDraft({
      licenseId: params.serverId,
      values: { ...NEW_LICENSE_CONFIGURATION },
    });
    setSettingsDraft({
      ...SETTINGS_DEFAULTS,
      IgnoredScripts: [],
      ClientLoaderBlacklist: [],
    });
    setLegacyPolicyDraft(Object.fromEntries(
      Object.entries(DEFAULT_LEGACY_DETECTION_POLICY).map(([key, value]) => [
        key,
        Array.isArray(value) ? [...value] : value,
      ]),
    ) as Partial<LegacyDetectionPolicy>);
  };

  const saveChanges = async () => {
    if (isLoading) return;
    if (!Number.isInteger(legacyPolicy.VehicleSpeedToleranceKmh)
      || legacyPolicy.VehicleSpeedToleranceKmh < -1 || legacyPolicy.VehicleSpeedToleranceKmh > 500) {
      toast.error("Enter a whole speed margin from 0 to 500 km/h, or clear it to use the default.");
      return;
    }
    try {
      if (hasServerChanges) {
        await updateSettings.mutateAsync({
          serverName: serverName ?? undefined,
          serverIp: serverIp ?? undefined,
          appealDiscordUrl: appealDiscordUrl ?? undefined,
        });
      }
      if (hasPolicyChanges) {
        await updatePolicy.mutateAsync({
          configuration: state,
          settings: {
            ...mergedSettings,
            LegacyDetectionPolicy: legacyPolicy,
          } as LicenseSettings,
        });
      }
      cancelChanges();
      toast.success("Configuration saved", legacyRepair.disabled.length > 0 ? {
        description: `${legacyRepair.disabled.length} empty-list legacy detection${legacyRepair.disabled.length === 1 ? " was" : "s were"} switched off safely.`,
      } : undefined);
    } catch {
      toast.error("Could not save configuration");
    }
  };

  const renderPolicyField = (field: keyof LegacyDetectionPolicy) => {
    const template = DEFAULT_LEGACY_DETECTION_POLICY[field];
    const value = legacyPolicy[field];
    const label = humanize(field);
    if (typeof template === "boolean") {
      return (
        <BooleanOption
          key={field}
          id={`legacy-${field}`}
          label={label}
          description={optionDescription(field)}
          checked={Boolean(value)}
          onCheckedChange={(checked) => setLegacyPolicyValue(field, checked)}
        />
      );
    }
    if (Array.isArray(template)) {
      return (
        <ListOptionEditor
          key={field}
          id={`legacy-${field}`}
          label={label}
          description={optionDescription(field)}
          values={value as Array<string | number>}
          numberList={field === "BlackListedExplosions"}
          onChange={(entries) => setLegacyPolicyList(field, entries)}
        />
      );
    }
    return (
      <div key={field} className="space-y-2 border-b border-border/70 p-3 last:border-b-0">
        <div className="flex items-center gap-2">
          <Label htmlFor={`legacy-${field}`}>{label}</Label>
          <InfoHint label={label} description={optionDescription(field)} />
        </div>
        <Input
          id={`legacy-${field}`}
          type={typeof template === "number" ? "number" : "text"}
          min={typeof template === "number" ? 0 : undefined}
          value={String(value ?? "")}
          onChange={(event) => setLegacyPolicyValue(field, event.target.value)}
        />
      </div>
    );
  };

  const renderConfigurationSection = (section: ConfigurationSection, query = "") => {
    const detections = (section.detections ?? []).filter((item) =>
      matchesQuery(query, item, detectionLabel(item), section.title, section.description));
    const policyFields = (section.policy ?? []).filter((field) =>
      matchesQuery(query, field, humanize(field), section.title, section.description));
    if (detections.length === 0 && policyFields.length === 0) return null;
    const Icon = CONFIGURATION_CATEGORY_ICONS[section.category] ?? ShieldCheck;
    return (
      <SectionCard key={`${section.category}-${section.title}`} title={section.title} description={section.description} icon={Icon}>
        {detections.map((item) => (
          <BooleanOption
            key={item}
            id={`detection-${item}`}
            label={detectionLabel(item)}
            description={optionDescription(item)}
            beta={BETA_DETECTION_TYPES.has(item) || UNVERIFIED_DETECTIONS.has(item)}
            warning={detectionWarning(item)}
            details={["Teleport", "AntiLuaMenu", "AntiFreeCam", "AntiVehicleModifications"].includes(item) ? (
              <Popover>
                <PopoverTrigger
                  aria-label={`Edit ${detectionLabel(item)} settings`}
                  className="rounded-sm p-1 text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary data-popup-open:bg-primary/10 data-popup-open:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <Pencil className="size-3.5" />
                </PopoverTrigger>
                <PopoverContent align="start" className={`${item === "Teleport" ? "w-80" : "w-96"} max-w-[calc(100vw-2rem)] gap-3 rounded-md border border-primary/25 p-4 shadow-xl`}>
                  <PopoverTitle>{detectionLabel(item)} settings</PopoverTitle>
                  {item === "Teleport" ? <>
                  <PopoverDescription>
                    Confirmed detections within 8 seconds. Requires Wails 0.2.47 or newer.
                  </PopoverDescription>
                  <Label htmlFor="teleport-detection-threshold">Detections before ban</Label>
                  <Select
                    value={Number(mergedSettings.TeleportDetectionThreshold ?? 2)}
                    onValueChange={(value) => { if (value !== null) setSetting("TeleportDetectionThreshold", "number", String(value)); }}
                  >
                    <SelectTrigger id="teleport-detection-threshold" className="h-9 w-full rounded-md data-popup-open:border-primary [&_svg]:-rotate-90 [&_svg]:transition-transform data-popup-open:[&_svg]:rotate-0 data-popup-open:[&_svg]:text-primary">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false} className="rounded-md border border-primary/30 bg-background p-1">
                      {[1, 2, 3, 4, 5].map((count) => (
                        <SelectItem key={count} value={count} className="rounded-sm px-3 py-2 data-[selected]:bg-primary/20 data-[selected]:text-primary hover:bg-primary hover:text-primary-foreground data-[highlighted]:bg-primary data-[highlighted]:text-primary-foreground focus:bg-primary focus:text-primary-foreground">
                          {count}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">The selected detection triggers the ban.</p>
                  </> : item === "AntiFreeCam" ? <>
                    <PopoverDescription>{optionDescription(item)}</PopoverDescription>
                    <ListOptionEditor
                      id="freecam-whitelist"
                      label="Whitelisted cameras"
                      description="Exact resource:camera-type pairs, case-insensitive. No wildcards. Starts empty."
                      values={legacyPolicy.FreeCamWhitelist}
                      numberList={false}
                      cameraNames
                      onChange={(entries) => setLegacyPolicyList("FreeCamWhitelist", entries)}
                    />
                    <p className="text-xs text-muted-foreground">Trust only your own camera resources. Any matching camera created inside that resource is exempt from Freecam. Requires Wails 0.2.49 or newer and updated Lua/JS integration.</p>
                  </> : item === "AntiLuaMenu" ? <>
                    <PopoverDescription>{optionDescription(item)}</PopoverDescription>
                    <ListOptionEditor
                      id="lua-menu-whitelist"
                      label="Whitelisted texture names"
                      description="Exact names only, case-insensitive. No partial matches or wildcards."
                      values={legacyPolicy.LuaMenuWhitelist}
                      numberList={false}
                      textureNames
                      onChange={(entries) => setLegacyPolicyList("LuaMenuWhitelist", entries)}
                    />
                    <p className="text-xs text-muted-foreground">Requires Wails 0.2.48 or newer.</p>
                  </> : <>
                    <PopoverDescription>{optionDescription(item)}</PopoverDescription>
                    <Label htmlFor="vehicle-speed-tolerance">Extra speed above model maximum (km/h)</Label>
                    <Input
                      id="vehicle-speed-tolerance"
                      type="number"
                      min={0}
                      max={500}
                      step={1}
                      placeholder="Default: model maximum + 50%"
                      value={legacyPolicy.VehicleSpeedToleranceKmh === -1 ? "" : legacyPolicy.VehicleSpeedToleranceKmh}
                      onChange={(event) => setLegacyPolicyValue("VehicleSpeedToleranceKmh", event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">0–500 extra km/h. Leave empty to keep the original 50% margin. Requires Wails 0.2.48 or newer.</p>
                  </>}
                  <p className="border-t border-border pt-3 text-xs text-muted-foreground">Use Save changes to apply.</p>
                </PopoverContent>
              </Popover>
            ) : undefined}
            checked={state[item] ?? false}
            onCheckedChange={(checked) => setDetection(item, checked)}
          />
        ))}
        {policyFields.map(renderPolicyField)}
      </SectionCard>
    );
  };

  const renderSettingsGroup = (group: (typeof SETTINGS_GROUPS)[number]) => {
    const fields = group.fields.filter(([key, label]) => matchesQuery(searchQuery, key, label, group.title));
    if (fields.length === 0) return null;
    return (
      <SectionCard key={group.title} title={group.title} description={group.description} icon={Settings}>
        {fields.map(([key, label, type]) => {
          const value = mergedSettings[key] ?? SETTINGS_DEFAULTS[key];
          if (type === "boolean") {
            return (
              <BooleanOption
                key={key}
                id={`setting-${key}`}
                label={label}
                description={optionDescription(key)}
                checked={Boolean(value)}
                onCheckedChange={(checked) => setSetting(key, type, checked)}
              />
            );
          }
          if (type === "list") {
            return (
              <ListOptionEditor
                key={key}
                id={`setting-${key}`}
                label={label}
                description={optionDescription(key)}
                values={Array.isArray(value) ? value as string[] : []}
                numberList={false}
                onChange={(entries) => setSettingsDraft((current) => ({
                  ...current,
                  [key]: entries.map(String),
                }))}
              />
            );
          }
          const inputValue = String(value ?? "");
          return (
            <div key={key} className="space-y-2 border-b border-border/70 p-3 last:border-b-0">
              <div className="flex items-center gap-2">
                <Label htmlFor={`setting-${key}`}>{label}</Label>
                <InfoHint label={label} description={optionDescription(key)} />
              </div>
              <Input
                id={`setting-${key}`}
                type={type === "number" ? "number" : key.endsWith("Webhook") ? "password" : "text"}
                autoComplete={key.endsWith("Webhook") ? "off" : undefined}
                value={inputValue}
                onChange={(event) => setSetting(key, type, event.target.value)}
              />
            </div>
          );
        })}
      </SectionCard>
    );
  };

  const renderServerSettings = () => (
    <SectionCard title="Server settings" description="Identity and network binding" icon={Server}>
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="server-name">Server name</Label>
          <Input id="server-name" value={serverName ?? license?.serverName ?? ""} onChange={(event) => setServerName(event.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="server-ip">Server IP</Label>
          <Input id="server-ip" className="font-mono" value={serverIp ?? license?.serverIp ?? ""} onChange={(event) => setServerIp(event.target.value)} />
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="appeal-url">Appeal Discord URL</Label>
          <Input id="appeal-url" value={appealDiscordUrl ?? license?.appealDiscordUrl ?? ""} onChange={(event) => setAppealDiscordUrl(event.target.value)} />
        </div>
      </div>
    </SectionCard>
  );

  // Server-side enforcement lives in the settings/policy PATCH routes, which restore both keys
  // from the stored row for a caller without the platform-admin role. Hiding the card here is
  // presentation only.
  const viewerIsPlatformAdmin = license?.viewerIsPlatformAdmin === true;

  const renderAdminSettings = () => {
    if (!viewerIsPlatformAdmin) return null;
    return (
      <SectionCard
        title="Wails staff"
        description="Visible to Wails platform admins only. These change how the resource behaves on a live server."
        icon={ShieldCheck}
      >
        <BooleanOption
          id="setting-DevMode"
          label="Developer mode"
          description={optionDescription("DevMode")}
          checked={Boolean(mergedSettings.DevMode)}
          onCheckedChange={(checked) => setSetting("DevMode", "boolean", checked)}
        />
        <BooleanOption
          id="setting-AutoUpdate"
          label="Automatic updates"
          description={optionDescription("AutoUpdate")}
          checked={Boolean(mergedSettings.AutoUpdate)}
          onCheckedChange={(checked) => setSetting("AutoUpdate", "boolean", checked)}
        />
      </SectionCard>
    );
  };

  const renderBetaFeatures = () => (
    <SectionCard
      title="Beta Features"
      description="Experimental infrastructure features under controlled rollout"
      icon={FileWarning}
    >
      <BooleanOption
        id="setting-AutoClientLoader"
        label="Auto Clientloader"
        description={optionDescription("AutoClientLoader")}
        beta
        checked={Boolean(mergedSettings.AutoClientLoader)}
        onCheckedChange={setAutoClientLoader}
      />
    </SectionCard>
  );

  const filteredConfigurationSections = CONFIGURATION_SECTIONS.filter((section) =>
    (section.detections ?? []).some((item) => matchesQuery(searchQuery, item, humanize(item), section.title, section.description))
    || (section.policy ?? []).some((field) => matchesQuery(searchQuery, field, humanize(field), section.title, section.description))
  );
  const filteredSettingsGroups = SETTINGS_GROUPS.filter((group) => group.fields.some(([key, label]) => matchesQuery(searchQuery, key, label, group.title)));
  const serverSearchMatch = matchesQuery(searchQuery, "server settings", "server name", "server ip", "appeal discord url");
  const autoClientLoaderSearchMatch = matchesQuery(
    searchQuery,
    "auto clientloader",
    "beta client loader",
    "lua scripts",
    "experimental infrastructure",
  );
  const searchResultCount = filteredConfigurationSections.reduce((total, section) => total
    + (section.detections ?? []).filter((item) => matchesQuery(searchQuery, item, humanize(item), section.title, section.description)).length
    + (section.policy ?? []).filter((field) => matchesQuery(searchQuery, field, humanize(field), section.title, section.description)).length, 0)
    + filteredSettingsGroups.reduce((total, group) => total + group.fields.filter(([key, label]) => matchesQuery(searchQuery, key, label, group.title)).length, 0)
    + (serverSearchMatch ? 3 : 0)
    + (autoClientLoaderSearchMatch ? 1 : 0);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Configuration" description="Configure every protection layer for this server" />

      <AlertDialog open={autoClientLoaderDialogOpen} onOpenChange={setAutoClientLoaderDialogState}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-yellow-500/15 text-yellow-500">
              <AlertTriangle />
            </AlertDialogMedia>
            <AlertDialogTitle>Enable Auto Clientloader Beta?</AlertDialogTitle>
            <AlertDialogDescription>
              Auto Clientloader is an experimental beta feature. It currently supports Lua client
              scripts only. JavaScript, C#, NUI and shared scripts continue using FiveM&apos;s standard
              loader. Enabling this feature modifies compatible resource manifests and requires a
              full FXServer restart. We recommend enabling it only after creating a complete backup
              of your server and resources.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 border border-yellow-500/30 bg-yellow-500/5 p-3">
            {([
              {
                key: "beta",
                text: "I understand that Auto Clientloader is experimental, currently supports Lua client scripts only, and may cause incompatibilities or startup errors.",
              },
              {
                key: "backup",
                text: "I have created a complete, restorable backup of my server, resources and configuration before enabling this feature.",
              },
              {
                key: "responsibility",
                text: "I understand that Wails and its developers are not responsible for data loss, damaged resources, downtime or other problems caused by this beta feature.",
              },
              {
                key: "reporting",
                text: "I agree to report errors and incompatibilities directly, including relevant logs and reproduction steps, so Auto Clientloader can be improved.",
              },
            ] as const).map((warning) => {
              const id = `auto-clientloader-warning-${warning.key}`;
              return (
                <div key={warning.key} className="flex items-start gap-3">
                  <Checkbox
                    id={id}
                    className="mt-0.5"
                    checked={autoClientLoaderAcknowledgements[warning.key]}
                    onCheckedChange={(checked) => setAutoClientLoaderAcknowledgement(warning.key, checked === true)}
                  />
                  <Label htmlFor={id} className="cursor-pointer text-sm leading-5 font-normal">
                    {warning.text}
                  </Label>
                </div>
              );
            })}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!allAutoClientLoaderWarningsAccepted}
              onClick={confirmAutoClientLoader}
            >
              Accept all and enable beta
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {hasPendingChanges ? (
        <div className="flex items-center gap-3 border-l-[3px] border-l-yellow-500 bg-card p-3 ring-1 ring-foreground/10">
          <AlertTriangle className="size-4 text-yellow-500" />
          <p className="flex-1 text-sm">You have unsaved configuration changes.</p>
          <Button size="sm" disabled={isSaving || isLoading} onClick={saveChanges}>
            {isSaving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            Save
          </Button>
        </div>
      ) : null}

      {legacyRepair.disabled.length > 0 ? (
        <div className="flex items-start gap-3 border border-yellow-500/60 bg-yellow-500/10 p-3 text-sm text-yellow-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <p>
            {legacyRepair.disabled.length} legacy detection{legacyRepair.disabled.length === 1 ? "" : "s"} use empty lists and will be saved as disabled: {legacyRepair.disabled.map(({ toggle }) => humanize(toggle)).join(", ")}. Add entries in the matching category before enabling them.
          </p>
        </div>
      ) : null}

      <Card>
        <CardContent className="space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search configuration options..."
              className="pl-9"
            />
          </div>
          <div className="flex flex-col justify-between gap-2 sm:flex-row">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={isSaving || isLoading} onClick={resetToDefaults}>
                <RotateCcw className="size-4" />
                Reset
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={!hasPendingChanges || isSaving} onClick={cancelChanges}>
                <X className="size-4" />
                Cancel changes
              </Button>
              <Button size="sm" disabled={!hasPendingChanges || isSaving || isLoading} onClick={saveChanges}>
                {isSaving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                Save changes
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-64" />)}
        </div>
      ) : searchQuery.trim() ? (
        searchResultCount > 0 ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Search className="size-4" />
              {searchResultCount} options found for “{searchQuery}”
            </div>
            <div className="columns-1 gap-4 md:columns-2 xl:columns-3">
              {serverSearchMatch ? renderServerSettings() : null}
              {autoClientLoaderSearchMatch ? renderBetaFeatures() : null}
              {filteredConfigurationSections.map((section) => renderConfigurationSection(section, searchQuery))}
              {filteredSettingsGroups.map(renderSettingsGroup)}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center border border-dashed p-12 text-center">
            <Search className="mb-4 size-12 text-muted-foreground/60" />
            <h3 className="font-medium">No results found</h3>
            <p className="mt-1 text-sm text-muted-foreground">No configuration option matches “{searchQuery}”.</p>
          </div>
        )
      ) : (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0 space-y-3">
          <div className="no-scrollbar w-full min-w-0 max-w-full overflow-x-auto overflow-y-hidden pb-1">
            <TabsList className="h-10! w-full min-w-max justify-start border border-border p-0">
              {CONFIG_TABS.map(({ value, label, icon: Icon }) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className="configuration-tab-trigger h-9! gap-2 overflow-hidden px-3 data-active:bg-primary data-active:text-primary-foreground"
                >
                  <Icon className="size-4" />
                  <span className="hidden sm:inline">{label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {CONFIG_TABS.map(({ value }) => (
            <TabsContent key={value} value={value}>
              <div className="columns-1 gap-4 space-y-4 md:columns-2 xl:columns-3">
                {CONFIGURATION_SECTIONS.filter((section) => section.category === value).map((section) => renderConfigurationSection(section))}
                {value === "Beta" ? renderBetaFeatures() : null}
                {value === "Settings" ? SETTINGS_GROUPS.map(renderSettingsGroup) : null}
                {value === "Settings" ? renderServerSettings() : null}
                {value === "Settings" ? renderAdminSettings() : null}
              </div>
            </TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  );
}
