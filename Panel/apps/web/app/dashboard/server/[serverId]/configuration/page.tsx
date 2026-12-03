"use client";

import {
  AlertTriangle,
  Ban,
  Box,
  Bug,
  Car,
  Check,
  FileWarning,
  Info,
  Loader2,
  Pencil,
  PersonStanding,
  RotateCcw,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Swords,
  User,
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
  BLOCKED_IPS_MAX,
  BLOCKED_IPS_SETTING_MIN_VERSION,
  DEFAULT_LEGACY_DETECTION_POLICY,
  DEFAULT_LICENSE_CONFIGURATION,
  NEW_LICENSE_CONFIGURATION,
  UNVERIFIED_DETECTIONS as UNVERIFIED_DETECTION_LIST,
  disableLegacyDetectionsWithEmptyLists,
  LEGACY_LIST_REQUIREMENTS,
  LICENSE_WEBHOOK_SETTING_KEYS,
  OWNER_ONLY_LEGACY_POLICY_KEYS,
  OWNER_ONLY_LICENSE_SETTING_KEYS,
  RUNTIME_SETTING_WIRE_LIMITS,
  fitsUtf8Bytes,
  isIpv4Address,
  utf8ByteLength,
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
      ["BlockedIPs", "Block custom IPs", "list"],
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
  { value: "Player", label: "Player", icon: User },
  { value: "Weapons", label: "Weapons", icon: Ban },
  { value: "Vehicles", label: "Vehicles", icon: Car },
  { value: "Peds", label: "Peds", icon: PersonStanding },
  { value: "Objects", label: "Objects", icon: Box },
  { value: "Explosions", label: "Explosions", icon: ShieldAlert },
  { value: "Attacks", label: "Attacks", icon: Swords },
  { value: "Executors", label: "Executors", icon: Bug },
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
    category: "Player",
    title: "Movement",
    description: "Teleport, noclip, speed and jump cheats",
    detections: [
      "Teleport", "NoClip", "SpeedHack", "AntiSuperJump", "AntiBlinkTeleport", "AntiReplicatedFastRun",
      "AntiInfiniteStamina", "AntiNoRagdoll",
    ],
  },
  {
    category: "Player",
    title: "Camera & Visibility",
    description: "Freecam, spectate and invisibility cheats",
    detections: [
      "AntiFreeCam", "AntiReplicatedFreeCam", "AntiSpectate", "Invisible", "AntiReplicatedInvisible",
      "AntiNightVisions",
    ],
  },
  {
    category: "Player",
    title: "Health Detections",
    description: "Block health, godmode and revive cheats",
    detections: [
      "AntiInfiniteRefill", "AntiOverrideHealthStats", "AntiInvincible", "Anti-Invincible V2",
      "AntiReplicatedPlayerFlags", "AntiNoCombatDamages", "AntiSelfRevive",
    ],
    policy: [
      "ClientReviveEvent",
    ],
  },
  {
    category: "Player",
    title: "Appearance & Session",
    description: "Model, outfit and session cheats",
    detections: [
      "AntiPedModelChange", "AntiChangeOutfit", "AntiAFKBypass", "AntiSoloSession",
    ],
  },
  {
    category: "Weapons",
    title: "Weapons Detections",
    description: "Control weapon spawning and management",
    detections: [
      "AntiWeaponSpawner", "GiveWeapon", "AntiRemoveWeapons", "WeaponBlacklist", "AntiWeaponSpoof",
    ],
    policy: [
      "AddonWeapons", "BlackListedWeapons",
    ],
  },
  {
    category: "Weapons",
    title: "Aim & Hits",
    description: "Aimbots and hits that cannot happen legitimately",
    detections: [
      "AimBot", "SilentAim", "SilentAimV2", "AntiKill", "AntiSpoofedBullets", "AntiIllegalHits", "AntiAimlessHits",
      "AntiWallHits", "AntiLongRangeHits", "AntiHitboxModifier",
    ],
  },
  {
    category: "Weapons",
    title: "Weapons Cheats",
    description: "Prevent weapon property and combat manipulation",
    detections: [
      "AntiWeaponComponentModifier", "AntiWeaponDamagesModifier", "AntiAmmoCheating", "AntiAmmoGive",
      "InfiniteAmmo", "AntiNoReload", "AntiNoRecoil", "ExplosiveBullets", "AntiSuperPunch",
    ],
  },
  {
    category: "Weapons",
    title: "Projectiles",
    description: "Manage projectile usage and limitations",
    detections: [
      "ProjectileWhitelist", "ProjectileLimiter",
    ],
    policy: [
      "WhiteListedProjectiles", "ProjectilesLimitIn5Seconds", "ProjectileWindowMs",
      "LogProjectileSpawnsToConsole",
    ],
  },
  {
    category: "Vehicles",
    title: "Vehicles Detections",
    description: "Control vehicle spawning",
    detections: [
      "SpawnVehicle", "SpawnVehicleAI", "AntiSpawnIsolatedVehicles", "VehicleBlacklist",
      "VehicleWhitelist", "VehicleLimiter",
    ],
    policy: [
      "BlackListedVehicles", "WhiteListedVehicles", "VehiclesLimitIn5Seconds", "VehicleWindowMs",
      "LogVehicleSpawnsToConsole",
    ],
  },
  {
    category: "Vehicles",
    title: "Vehicle Cheats",
    description: "Speed, repair, godmode and other vehicle cheats",
    detections: [
      "AntiVehicleModifications", "AntiTeleportInVehicle", "AntiVehicleGodmode",
      "AntiReplicatedVehicleGodmode", "AntiVehicleRepair", "AntiVehicleFuel", "AntiVehicleParachute",
      "AntiBulletproofTires", "AntiVehiclePlateChanger", "AntiRainbowVehicle",
    ],
    policy: [
      "NoCarKill", "DeleteVehicleOnDestroy",
    ],
  },
  {
    category: "Vehicles",
    title: "Vehicle Attacks",
    description: "Menus that throw, steal or blow up other players' vehicles",
    detections: [
      "AntiThrowVehicles", "AntiVehicleTelekinesis", "AntiRemoteVehicleControl", "AntiVehicleHijack",
      "RestoreHijackedVehicles", "AntiVehicleExplode", "AntiBombVehicles", "AntiForeignNetEvents",
      "AntiFrameworkSpawnAbuse", "Magneto", "AntiAttachVehicles",
    ],
  },
  {
    category: "Peds",
    title: "Peds Detections",
    description: "Manage ped spawning and limitations",
    detections: [
      "SpawnPed", "SpawnPedAI", "PedBlacklist", "PedWhitelist", "PedLimiter",
    ],
    policy: [
      "BlackListedPeds", "WhiteListedPeds", "PedsLimitIn5Seconds", "PedWindowMs",
      "DisableNPCPopulation", "LogPedSpawnsToConsole",
    ],
  },
  {
    category: "Objects",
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
      "ExplosionLimiter", "AntiRemoteExplosions", "AntiRemoteDetonation",
    ],
    policy: [
      "BlackListedExplosions", "ExplosionsLimitIn5Seconds", "ExplosionWindowMs", "CancelAllExplosions",
      "CancelAllFires", "LogExplosionSpawnsToConsole",
    ],
  },
  {
    category: "Explosions",
    title: "Particles Detections",
    description: "Control particle effects and limitations",
    detections: [
      "SpawnParticle", "ParticleWhitelist", "AttachedParticle", "ParticleScale",
    ],
    policy: [
      "WhiteListedParticles", "MaxParticleScale", "LogParticleSpawnsToConsole",
    ],
  },
  {
    category: "Attacks",
    title: "Attacks on Players",
    description: "Menus that kill, spawn on, attach to or control other players",
    detections: [
      "AntiRemoteKill", "AntiRemoteSpawn", "AntiAttachToPlayer", "AntiPedClipping",
      "AntiPedTaskHijack", "AntiRequestControl", "AntiTaskSpam", "AntiClearTasks",
      "AntiRagdollExploit", "AntiBurnPlayer", "ForcedAnimationBlock",
    ],
    policy: [
      "BlackListedAnimations",
    ],
  },
  {
    category: "Attacks",
    title: "Crashers & Exploits",
    description: "Crash, lag and disconnect exploits",
    detections: [
      "AntiPlayerCrasher", "AntiStateBagCrash", "StateBagCrashPayload", "ChatCrashPayload",
      "SuspiciousDropReason", "AntiSoundExploits", "AntiVoiceExploits", "AntiNetEventAbuse",
    ],
    policy: [
      "SuspiciousDropReasons", "ChatPayloadFragments",
    ],
  },
  {
    category: "Executors",
    title: "Executors Detections",
    description: "Detect and block cheat executors and menus",
    detections: [
      "AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4", "AntiLuaMenu",
      "AntiExecutorApi", "AntiInputBox", "AntiDevTools",
    ],
  },
  {
    category: "Executors",
    title: "Code Injection",
    description: "Menus running code inside your resources",
    detections: [
      "AntiCodeInjection", "AntiThreadInjection", "AntiLoadInjection", "AntiResourceInjection", "AntiResourceHijack",
      "AntiResourceStop", "AntiMonitorInjection", "AntiTxAdminSpoof",
    ],
  },
  {
    category: "Executors",
    title: "Anti-Spoof",
    description: "Cheats that fake game values",
    detections: [
      "AntiNativeSpoof", "AntiNativeHookSpoof", "AntiEventBlock", "AntiTelemetrySpoof",
      "AntiSkipStateSpoof", "AntiVehicleStateSpoof", "AntiDeathStateSpoof", "AntiSwimStateSpoof",
      "AntiModelStateSpoof", "AntiAttachStateSpoof",
    ],
  },
  {
    category: "Executors",
    title: "Events Detections",
    description: "Protect against event triggering exploits",
    policy: [
      "IgnoredEvents",
    ],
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
  AntiESP: false,
  IgnoredScripts: [],
  ClientLoaderBlacklist: [],
  BlockedIPs: [],
});

type AntiEspAcknowledgements = {
  performance: boolean;
  sideEffects: boolean;
  testFirst: boolean;
};

const emptyAntiEspAcknowledgements = (): AntiEspAcknowledgements => ({
  performance: false,
  sideEffects: false,
  testFirst: false,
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
  SpeedHack: "Anti SpeedHack",
  AimBot: "Aimbot",
  AntiPlayerCrasher: "Anti-Player Crasher",
  AntiSoloSession: "Anti-Solo Session",
  AntiVehicleModifications: "Anti-Vehicle Modifications",
  AntiReplicatedPlayerFlags: "Anti Godmode & Super Jump",
  AntiReplicatedFreeCam: "Anti Freecam (Server)",
  AntiLongRangeHits: "Anti Long-Range Hits",
  AntiIllegalHits: "Anti Illegal Hits",
  AntiVehicleExplode: "Anti Vehicle Explode",
  AntiAimlessHits: "Anti Aimless Hits",
  AntiWallHits: "Anti Wall Hits",
  AntiVehicleHijack: "Anti Vehicle Hijack",
  RestoreHijackedVehicles: "Restore Hijacked Vehicles",
  AntiPedClipping: "Anti Ped Clipping",
  AntiRemoteExplosions: "Anti Remote Explosions",
  AntiReplicatedVehicleGodmode: "Anti Vehicle Godmode (Server)",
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
  AntiRequestControl: "Server-wide: restricts entity control requests and disables networked entity state bags.",
  AntiSoundExploits: "Disables networked sounds.",
  AntiBombVehicles: "Disables networked phone explosions.",
  AntiRagdollExploit: "Blocks ragdoll requests until the next restart.",
  AntiPickupSpawn: "Blocks pickup reward events until the next restart.",
  AntiPedTaskHijack: "Blocks ped sequence tasks until the next restart.",
  AntiNetEventAbuse: "Blocks engine events until the next restart.",
});

/** Not yet run on a live server: shown as a small Beta badge instead of a paragraph. The list is
 * shared with the license defaults, which start these off. */
const UNVERIFIED_DETECTIONS = new Set<string>(UNVERIFIED_DETECTION_LIST);

function detectionWarning(key: string) {
  return DETECTION_WARNINGS[key];
}

/**
 * Customer-visible text. Rule (owner, 2026-10-07): say WHICH kind of cheat a switch is aimed at and
 * what the owner has to do or must expect (bypass staff, test first, lists, side effects, version).
 * Never say HOW it is detected: no signals, natives, thresholds, timings, exclusions, known gaps,
 * internal names or "not measured" notes ("Beta" is the badge for that).
 */
function optionDescription(key: string) {
  if (key === "NoClip") {
    return "Detects noclip cheats. Put staff who use a noclip tool in a bypass group.";
  }
  if (key === "AntiWeaponSpawner") {
    return "Detects spawned weapons. Change the weapon lists while the server is empty.";
  }
  if (key === "SpawnVehicle" || key === "SpawnObject" || key === "SpawnPed") {
    return "Only for servers that create every vehicle, prop and ped on the server. Spawns made by client scripts (for example a garage or shop) are blocked and the player is banned, so leave this off if your scripts spawn on the client.";
  }
  if (key === "AntiLuaMenu") {
    return "Detects known cheat menus. The pencil lets you whitelist exact names your own scripts use.";
  }
  if (key === "AntiVehicleModifications") {
    return "Detects modified vehicles (speed and handling cheats). The pencil adjusts the speed margin.";
  }
  if (key === "AntiReplicatedPlayerFlags") {
    return "Detects godmode, super jump and damage boosts.";
  }
  if (key === "AntiReplicatedFreeCam") {
    return "Detects freecam cheats. Put staff in a bypass group.";
  }
  if (key === "AntiLongRangeHits") {
    return "Detects shooting from impossible distances. Servers with modified weapon ranges keep it off.";
  }
  if (key === "AntiRemoteSpawn") {
    return "Detects spawn-on-player and vehicle-rain cheats. The spawn is always blocked; repeated attempts are banned.";
  }
  if (key === "AntiRemoteKill") {
    return "Detects kill-player menus. The hit is always blocked.";
  }
  if (key === "AntiVehicleExplode") {
    return "Detects menus that blow up other players' vehicles. The hit is blocked; a repeat is banned. Test on staging first.";
  }
  if (key === "AntiIllegalHits") {
    return "Detects hits a shooter cannot legitimately make. Hits are blocked and the shooter is banned. Servers with heavily customised weapons or networking test on staging first.";
  }
  if (key === "AntiAimlessHits") {
    return "Detects aim-assist and silent-aim style hits. Hits are blocked and the shooter is banned. Test on staging first.";
  }
  if (key === "AntiWallHits") {
    return "Detects shooting through walls. Test on staging first.";
  }
  if (key === "AntiMonitorInjection") {
    return "Detects cheat menus injecting content through txAdmin.";
  }
  if (key === "AntiCodeInjection") {
    return "Detects cheat menus running code inside your server's resources. Test on staging first.";
  }
  if (key === "AntiTxAdminSpoof") {
    return "Detects cheat menus that fake txAdmin actions.";
  }
  if (key === "AntiChangeOutfit") {
    return "Detects cheat menus that change a player's outfit. Test on staging first and put staff who use an outfit menu in a bypass group.";
  }
  if (key === "AntiStateBagCrash") {
    return "Detects a crash method used by cheaters.";
  }
  if (key === "AntiRemoteVehicleControl") {
    return "Detects \"ram player\" menus that drive vehicles into other players.";
  }
  if (key === "AntiVehicleTelekinesis") {
    return "Detects menus that throw or drag other players' vehicles (Hulk, Physics Gun, Black Hole). The vehicle is put back and the player is banned.";
  }
  if (key === "AntiVehicleHijack") {
    return "Detects menus that steal or delete other players' vehicles. Test on staging first.";
  }
  if (key === "RestoreHijackedVehicles") {
    return "Needs Anti Vehicle Hijack. Recreates a stolen vehicle that was deleted. Tuning and damage are lost.";
  }
  if (key === "AntiPedClipping") {
    return "Detects players who bug into other players to throw them. Thrown players are put back. Test on staging first.";
  }
  if (key === "AntiTaskSpam") {
    return "Detects menus that lag nearby players with rapid animation spam (\"Lag Players\").";
  }
  if (key === "AntiSelfRevive") {
    return "Detects revive menus.";
  }
  if (key === "AntiRemoteDetonation") {
    return "Detects explosives set off remotely next to other players.";
  }
  if (key === "AntiFrameworkSpawnAbuse") {
    return "Detects abuse of the ESX and QBCore vehicle spawn callbacks to drop vehicles on other players.";
  }
  if (key === "AntiBlinkTeleport") {
    return "Detects menus that teleport to another player and straight back (kick from vehicle, launch player, steal vehicle). Test on staging first.";
  }
  if (key === "AntiReplicatedFastRun") {
    return "Detects fast-run and move-rate menus. Scripts that boost player speed can trip it; test on staging first.";
  }
  if (key === "AntiReplicatedInvisible") {
    return "Detects invisibility cheats. Put staff who use noclip or txAdmin tools in a bypass group.";
  }
  if (key === "AntiAttachToPlayer") {
    return "Detects menus that attach props, peds or vehicles to other players. The entities are deleted.";
  }
  if (key === "AntiExecutorApi") {
    return "Detects cheat executors.";
  }
  if (key === "AntiResourceHijack") {
    return "Detects cheat menus that take over the anticheat's or your resources' interfaces. Test on staging first.";
  }
  if (key === "AntiThreadInjection") {
    return "Detects cheat menus starting their own code inside your resources. Test on staging first.";
  }
  if (key === "SilentAimV2") {
    return "Detects silent aim: hits on players the crosshair was not on. Test on staging first.";
  }
  if (key === "AntiLoadInjection") {
    return "Detects cheat menus that slip their code into your resources while they load. Works together with Anti Code Injection. Test on staging first, and restart a resource after editing its files.";
  }
  if (key === "AntiNativeHookSpoof") {
    return "Detects cheat menus that fake game values for every script.";
  }
  if (key === "AntiEventBlock") {
    return "Detects menus that switch off game events to hide their actions.";
  }
  if (key === "AntiWeaponSpoof") {
    return "Detects menus that hide held weapons from the anticheat.";
  }
  if (key === "AntiRemoteExplosions") {
    return "Detects explosions set off remotely next to players.";
  }
  if (key === "AntiReplicatedVehicleGodmode") {
    return "Detects vehicles that take no damage.";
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
    return "Detects menus that set other players on fire.";
  }
  if (key === "AntiNetEventAbuse") {
    return "Blocks engine events only cheats send.";
  }
  if (key === "SpawnVehicleAI" || key === "SpawnPedAI") {
    return "Blocks vehicles and peds created by spawn menus. Prevention only: this never issues a permanent ban.";
  }
  if (key === "AntiThrowVehicles") {
    return "Detects menus that throw vehicles at other players.";
  }
  if (key === "VehicleBlacklist") {
    return "Rejects blacklisted vehicle models.";
  }
  if (key === "BlockedIPs") {
    return `Players connecting from these IPv4 addresses cannot join. Shared and mobile addresses can belong to many players, so list only addresses you are sure about. Put staff in a bypass group so they are never locked out. Requires Wails ${BLOCKED_IPS_SETTING_MIN_VERSION} or newer.`;
  }
  if (key === "DevMode") {
    return "Prints the resource's full diagnostic output to the server console and forwards it to the staff log stream. Leave off for normal operation.";
  }
  if (key === "AutoUpdate") {
    return "Lets the resource pull and activate a newer signed release at boot, restarting itself once. Off keeps the deployed build until it is replaced by hand.";
  }
  if (key === "AutoClientLoader") {
    return "Loads compatible Lua client scripts through Wails.";
  }
  if (key === "AntiESP") {
    return "Beta. Protects against ESP and wallhack-style overlays. It runs on every player's PC and costs frame time that grows with the players in range and with the frame rate, so test it on a quiet server first. Players in a Bypass group are not affected. Requires Wails 0.4.27 or newer.";
  }
  if (key === "WailsConnectionLogs") {
    return "Shows the Wails connection notification at the top of the player's screen when joining. Enabled by default. Turning it off only hides this message; protection and connection logs are unchanged. Requires Wails 0.2.49 or newer.";
  }
  if (key === "BanHologram") {
    return "Shows a floating Wails logo and \"banned by our anticheat\" text over a banned player to everyone nearby. Enabled by default. Turning it off only hides this effect; bans are unchanged. Requires Wails 0.4.26 or newer.";
  }
  if (key === "AntiFreeCam") {
    return "Detects free-camera cheats. The pencil lets you exempt trusted resource cameras. Requires the Wails Lua/JS integration in that resource.";
  }
  if (key === "AntiInternalCheatV1" || key === "AntiInternalCheatV3" || key === "AntiInternalCheatV4") {
    return "Detects cheat overlays and internal cheat menus.";
  }
  if (key === "AntiPlayerCrasher") {
    return "Detects major player-crashing methods used by cheaters.";
  }
  if (key === "AntiSoloSession") {
    return "Detects players entering solo sessions without permission.";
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
  locked = false,
  warning,
  warningLabel = "Server-wide",
  details,
  onCheckedChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  beta?: boolean;
  /** Visible but not editable for this viewer (owner-only setting). */
  locked?: boolean;
  /**
   * Rendered inline rather than inside the InfoHint. These are the switches that change the whole
   * FXServer rather than one player's enforcement, so the consequence has to be readable without
   * hovering anything.
   */
  warning?: string;
  /** Badge next to the label while `warning` is set. */
  warningLabel?: string;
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
              {warningLabel}
            </Badge>
          ) : null}
          <InfoHint label={label} description={description} />
          {details}
        </div>
        {warning ? (
          <p className="text-xs leading-snug text-amber-500/90">{warning}</p>
        ) : null}
      </div>
      <Switch id={id} checked={checked} disabled={locked} onCheckedChange={onCheckedChange} />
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
  ipAddresses = false,
  locked = false,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  values: Array<string | number>;
  numberList: boolean;
  textureNames?: boolean;
  cameraNames?: boolean;
  /** IPv4 addresses only: anything else is refused before it can reach the list. */
  ipAddresses?: boolean;
  /** Visible but not editable for this viewer (owner-only setting). */
  locked?: boolean;
  onChange: (values: Array<string | number>) => void;
}) {
  const [newItem, setNewItem] = useState("");
  const maxItems = ipAddresses ? BLOCKED_IPS_MAX : 512;

  const addItems = (rawItems: string[]) => {
    const existing = new Set(values.map((value) => String(value).toLowerCase()));
    const additions: Array<string | number> = [];
    for (const rawItem of rawItems) {
      if (values.length + additions.length >= maxItems) break;
      const trimmed = rawItem.trim();
      if (!trimmed || !fitsUtf8Bytes(trimmed, 128)) continue;
      if (ipAddresses && !isIpv4Address(trimmed)) continue;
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
      if (rawItems.some((item) => item.trim())) {
        toast.error(ipAddresses
          ? "No valid IPv4 addresses were added. Use the form 203.0.113.7."
          : `No valid ${numberList ? "integer" : "list"} entries were added.`);
      }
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
        {locked ? (
          <p id={id} className="text-xs text-muted-foreground">Only the server owner can change this list.</p>
        ) : (
        <div className={textureNames || cameraNames ? "flex flex-wrap gap-2" : "flex flex-col gap-2 sm:flex-row"}>
          <Input
            id={id}
            value={newItem}
            onChange={(event) => setNewItem(event.target.value)}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            placeholder={cameraNames ? "resource:CAMERA_TYPE" : textureNames ? "Exact name" : ipAddresses ? "Add an IP address, or paste a comma/newline separated list..." : "Add a model name or hash, or paste a comma/newline separated list..."}
            className="flex-1"
          />
          <Button type="button" variant="outline" size="sm" onClick={() => addItems([newItem])}>Add</Button>
          <Button type="button" variant="outline" size="sm" disabled={values.length === 0} onClick={() => onChange([])}>Clear All</Button>
        </div>
        )}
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
              {locked ? null : (
                <button
                  type="button"
                  aria-label={`Remove ${String(value)}`}
                  className="ml-1 rounded-full hover:bg-muted"
                  onClick={() => onChange(values.filter((_, valueIndex) => valueIndex !== index))}
                >
                  <X className="size-3" />
                </button>
              )}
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
  // The server enforces the same split on write. For anyone else the webhooks arrive masked and
  // the owner-only values are shown read-only, never posted back.
  const canManageOwnerSettings = license?.viewerIsPlatformAdmin === true || license?.viewerIsOwner === true;
  const isOwnerOnlySetting = (key: string) =>
    !canManageOwnerSettings && (OWNER_ONLY_LICENSE_SETTING_KEYS as readonly string[]).includes(key);
  const isOwnerOnlyPolicyField = (key: string) =>
    !canManageOwnerSettings && (OWNER_ONLY_LEGACY_POLICY_KEYS as readonly string[]).includes(key);
  const [activeTab, setActiveTab] = useState("Player");
  const [searchQuery, setSearchQuery] = useState("");
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverIp, setServerIp] = useState<string | null>(null);
  const [appealDiscordUrl, setAppealDiscordUrl] = useState<string | null>(null);
  const [autoClientLoaderDialogOpen, setAutoClientLoaderDialogOpen] = useState(false);
  const [autoClientLoaderAcknowledgements, setAutoClientLoaderAcknowledgements] =
    useState<AutoClientLoaderAcknowledgements>(emptyAutoClientLoaderAcknowledgements);
  const [antiEspDialogOpen, setAntiEspDialogOpen] = useState(false);
  const [antiEspAcknowledgements, setAntiEspAcknowledgements] =
    useState<AntiEspAcknowledgements>(emptyAntiEspAcknowledgements);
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

  const setAntiEsp = (checked: boolean) => {
    if (checked) {
      setAntiEspAcknowledgements(emptyAntiEspAcknowledgements());
      setAntiEspDialogOpen(true);
      return;
    }
    setSetting("AntiESP", "boolean", false);
  };

  const allAntiEspWarningsAccepted = Object.values(antiEspAcknowledgements).every(Boolean);

  const setAntiEspAcknowledgement = (key: keyof AntiEspAcknowledgements, checked: boolean) => {
    setAntiEspAcknowledgements((current) => ({ ...current, [key]: checked }));
  };

  const setAntiEspDialogState = (open: boolean) => {
    setAntiEspDialogOpen(open);
    if (!open) setAntiEspAcknowledgements(emptyAntiEspAcknowledgements());
  };

  const confirmAntiEsp = () => {
    if (!allAntiEspWarningsAccepted) return;
    setSetting("AntiESP", "boolean", true);
    setAntiEspDialogState(false);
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
    setSettingsDraft(Object.fromEntries(
      Object.entries({ ...SETTINGS_DEFAULTS, IgnoredScripts: [], ClientLoaderBlacklist: [], BlockedIPs: [] })
        .filter(([key]) => !isOwnerOnlySetting(key)),
    ));
    setLegacyPolicyDraft(Object.fromEntries(
      Object.entries(DEFAULT_LEGACY_DETECTION_POLICY)
        .filter(([key]) => !isOwnerOnlyPolicyField(key))
        .map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]),
    ) as Partial<LegacyDetectionPolicy>);
  };

  const withoutMaskedWebhooks = (settings: Record<string, unknown>) =>
    canManageOwnerSettings
      ? settings
      : Object.fromEntries(Object.entries(settings).filter(([key]) =>
          !(LICENSE_WEBHOOK_SETTING_KEYS as readonly string[]).includes(key)));

  const saveChanges = async () => {
    if (isLoading) return;
    if (!Number.isInteger(legacyPolicy.VehicleSpeedToleranceKmh)
      || legacyPolicy.VehicleSpeedToleranceKmh < -1 || legacyPolicy.VehicleSpeedToleranceKmh > 500) {
      toast.error("Enter a whole speed margin from 0 to 500 km/h, or clear it to use the default.");
      return;
    }
    if (!fitsUtf8Bytes(String(mergedSettings.BanMessage ?? "").trim(), RUNTIME_SETTING_WIRE_LIMITS.banMessageBytes)) {
      toast.error(`The ban message is too long. It may use at most ${RUNTIME_SETTING_WIRE_LIMITS.banMessageBytes} bytes.`);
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
            ...withoutMaskedWebhooks(mergedSettings),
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
          locked={isOwnerOnlyPolicyField(field)}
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
                    Number of confirmed detections before a ban. Only used by older Wails versions, newer versions ban on the first detection.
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
                      label="Whitelisted names"
                      description="Exact names only, case-insensitive. No partial matches or wildcards."
                      values={legacyPolicy.LuaMenuWhitelist}
                      numberList={false}
                      textureNames
                      onChange={(entries) => setLegacyPolicyList("LuaMenuWhitelist", entries)}
                    />
                    <p className="text-xs text-muted-foreground">Requires Wails 0.2.48 or newer.</p>
                  </> : <>
                    <PopoverDescription>{optionDescription(item)}</PopoverDescription>
                    <Label htmlFor="vehicle-speed-tolerance">Extra speed margin (km/h)</Label>
                    <Input
                      id="vehicle-speed-tolerance"
                      type="number"
                      min={0}
                      max={500}
                      step={1}
                      placeholder="Default margin"
                      value={legacyPolicy.VehicleSpeedToleranceKmh === -1 ? "" : legacyPolicy.VehicleSpeedToleranceKmh}
                      onChange={(event) => setLegacyPolicyValue("VehicleSpeedToleranceKmh", event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">0–500 extra km/h. Leave empty to use the default margin. Requires Wails 0.2.48 or newer.</p>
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
          const locked = isOwnerOnlySetting(key);
          if (type === "boolean") {
            return (
              <BooleanOption
                key={key}
                id={`setting-${key}`}
                label={label}
                description={optionDescription(key)}
                checked={Boolean(value)}
                locked={locked}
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
                ipAddresses={key === "BlockedIPs"}
                locked={locked}
                onChange={(entries) => setSettingsDraft((current) => ({
                  ...current,
                  [key]: entries.map(String),
                }))}
              />
            );
          }
          const inputValue = String(value ?? "");
          if (locked) {
            return (
              <div key={key} className="space-y-1 border-b border-border/70 p-3 last:border-b-0">
                <div className="flex items-center gap-2">
                  <Label htmlFor={`setting-${key}`}>{label}</Label>
                  <InfoHint label={label} description={optionDescription(key)} />
                </div>
                <p id={`setting-${key}`} className="text-sm text-muted-foreground">
                  {inputValue ? "Configured" : "Not set"} · only the server owner can change this
                </p>
              </div>
            );
          }
          const banMessageTooLong = key === "BanMessage"
            && !fitsUtf8Bytes(inputValue.trim(), RUNTIME_SETTING_WIRE_LIMITS.banMessageBytes);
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
                aria-invalid={banMessageTooLong || undefined}
                value={inputValue}
                onChange={(event) => setSetting(key, type, event.target.value)}
              />
              {key === "BanMessage" ? (
                <p className={`text-xs ${banMessageTooLong ? "text-destructive" : "text-muted-foreground"}`}>
                  {utf8ByteLength(inputValue.trim())} / {RUNTIME_SETTING_WIRE_LIMITS.banMessageBytes} bytes
                  {banMessageTooLong ? " · too long, shorten it to save" : " · accented and non-Latin letters use 2 to 4 bytes each"}
                </p>
              ) : null}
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
      <BooleanOption
        id="setting-AntiESP"
        label="Anti ESP"
        description={optionDescription("AntiESP")}
        beta
        warning="Uses CPU on every player's PC. The cost grows with the players in range and the frame rate. Test on a quiet server before enabling it on a full one."
        warningLabel="Performance"
        checked={Boolean(mergedSettings.AntiESP)}
        onCheckedChange={setAntiEsp}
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
    "anti esp",
    "esp wallhack overlay",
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

      <AlertDialog open={antiEspDialogOpen} onOpenChange={setAntiEspDialogState}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-yellow-500/15 text-yellow-500">
              <AlertTriangle />
            </AlertDialogMedia>
            <AlertDialogTitle>Enable Anti ESP Beta?</AlertDialogTitle>
            <AlertDialogDescription>
              Anti ESP is an experimental beta feature and it costs performance. It runs on every
              player&apos;s PC, and the cost grows with the number of players in range and with the
              frame rate. On a full server it can noticeably lower frame rates on weaker PCs. Enable
              it on a quiet server first and watch the resource monitor before using it on a
              busy one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 border border-yellow-500/30 bg-yellow-500/5 p-3">
            {([
              {
                key: "performance",
                text: "I understand that Anti ESP uses CPU on every player's PC, that the cost grows with the players in range and the frame rate, and that it can lower frame rates on weaker PCs.",
              },
              {
                key: "sideEffects",
                text: "I understand that it can interfere with scripts and features that depend on other players being visible or on their positions, and that Wails cannot test every script.",
              },
              {
                key: "testFirst",
                text: "I will test it on a quiet server first, and turn it off again if players report lower frame rates or odd behaviour.",
              },
            ] as const).map((warning) => {
              const id = `anti-esp-warning-${warning.key}`;
              return (
                <div key={warning.key} className="flex items-start gap-3">
                  <Checkbox
                    id={id}
                    className="mt-0.5"
                    checked={antiEspAcknowledgements[warning.key]}
                    onCheckedChange={(checked) => setAntiEspAcknowledgement(warning.key, checked === true)}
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
              disabled={!allAntiEspWarningsAccepted}
              onClick={confirmAntiEsp}
            >
              Accept all and enable beta
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {legacyRepair.disabled.length > 0 ? (
        <div className="flex items-start gap-3 border border-yellow-500/60 bg-yellow-500/10 p-3 text-sm text-yellow-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <p>
            {legacyRepair.disabled.length} legacy detection{legacyRepair.disabled.length === 1 ? "" : "s"} use empty lists and will be saved as disabled: {legacyRepair.disabled.map(({ toggle }) => humanize(toggle)).join(", ")}. Add entries in the matching category before enabling them.
          </p>
        </div>
      ) : null}

      <div className="sticky top-0 z-20 -mx-4 bg-background/70 px-4 py-2 backdrop-blur-md md:-mx-6 md:px-6">
        <div
          className={`flex flex-col gap-3 rounded-xl bg-card/90 p-3 ring-1 transition-shadow lg:flex-row lg:items-center ${
            hasPendingChanges ? "ring-yellow-500/45 shadow-[0_0_24px_-8px] shadow-yellow-500/30" : "ring-foreground/10"
          }`}
        >
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search configuration options..."
              className="pl-9"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" disabled={isSaving || isLoading} onClick={resetToDefaults}>
              <RotateCcw className="size-4" />
              Reset
            </Button>
            <span aria-hidden className="mx-1 hidden h-5 w-px bg-border sm:block" />
            <span
              role="status"
              className={`flex items-center gap-1.5 px-1 text-xs ${hasPendingChanges ? "text-yellow-500" : "text-muted-foreground"}`}
            >
              <span className={`size-1.5 rounded-full ${hasPendingChanges ? "animate-pulse bg-yellow-500" : "bg-muted-foreground/50"}`} />
              {hasPendingChanges ? "Unsaved changes" : "No unsaved changes"}
            </span>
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
      </div>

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
                {value === "Settings" ? SETTINGS_GROUPS.map(renderSettingsGroup) : null}
                {value === "Settings" ? renderBetaFeatures() : null}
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
