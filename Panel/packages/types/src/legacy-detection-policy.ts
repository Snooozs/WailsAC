export type LegacyDetectionPolicyValue = boolean | number | string | string[] | number[];

export type LegacyDetectionPolicy = {
  ClientReviveEvent: string;
  IgnoredEvents: string[];
  IgnoredExecutionPatterns: string[];
  AddonWeapons: string[];
  BlackListedWeapons: string[];
  WhiteListedProjectiles: string[];
  ProjectilesLimitIn5Seconds: number;
  ProjectileWindowMs: number;
  LogProjectileSpawnsToConsole: boolean;
  BlackListedVehicles: string[];
  WhiteListedVehicles: string[];
  VehiclesLimitIn5Seconds: number;
  VehicleWindowMs: number;
  DeleteVehicleOnDestroy: boolean;
  NoCarKill: boolean;
  LogVehicleSpawnsToConsole: boolean;
  BlackListedPeds: string[];
  WhiteListedPeds: string[];
  PedsLimitIn5Seconds: number;
  PedWindowMs: number;
  DisableNPCPopulation: boolean;
  LogPedSpawnsToConsole: boolean;
  BlackListedObjects: string[];
  WhiteListedObjects: string[];
  ObjectsLimitIn5Seconds: number;
  ObjectWindowMs: number;
  LogObjectSpawnsToConsole: boolean;
  BlackListedExplosions: number[];
  ExplosionsLimitIn5Seconds: number;
  ExplosionWindowMs: number;
  CancelAllExplosions: boolean;
  CancelAllFires: boolean;
  LogExplosionSpawnsToConsole: boolean;
  WhiteListedParticles: string[];
  MaxParticleScale: number;
  LogParticleSpawnsToConsole: boolean;
  SuspiciousDropReasons: string[];
  ChatPayloadFragments: string[];
};

export const DEFAULT_LEGACY_DETECTION_POLICY: Readonly<LegacyDetectionPolicy> = Object.freeze({
  ClientReviveEvent: "esx_ambulancejob:revive",
  IgnoredEvents: [],
  IgnoredExecutionPatterns: [],
  AddonWeapons: [],
  BlackListedWeapons: [
    "weapon_raypistol", "weapon_raycarbine", "weapon_railgun", "weapon_rpg",
    "weapon_grenadelauncher_smoke", "weapon_grenadelauncher", "weapon_minigun",
    "weapon_firework", "weapon_hominglauncher", "weapon_compactlauncher", "weapon_rayminigun",
    "weapon_grenade", "weapon_molotov", "weapon_stickybomb", "weapon_proxmine",
    "weapon_pipebomb", "weapon_emplauncher", "weapon_railgunxm3",
  ],
  WhiteListedProjectiles: ["weapon_bzgas", "weapon_snowball", "weapon_smokegrenade"],
  ProjectilesLimitIn5Seconds: 8,
  ProjectileWindowMs: 5_000,
  LogProjectileSpawnsToConsole: true,
  BlackListedVehicles: [
    "submersible", "submersible2", "tug", "avisa", "dinghy5", "kosatka", "raiju",
    "conada2", "patrolboat", "cerberus", "cerberus2", "cerberus3", "hauler", "hauler2",
    "phantom2", "stockade3", "terbyte", "issi6", "issi5", "issi4", "riot2", "akula",
    "annihilator", "annihilator2", "buzzard", "cargobob", "cargobob2", "cargobob3",
    "cargobob4", "hunter", "savage", "skylift", "valkyrie", "valkyrie2", "bulldozer",
    "cutter", "dump", "handler", "apc", "barrage", "chernobog", "halftrack", "khanjali",
    "minitank", "rhino", "scarab", "scarab2", "scarab3", "thruster", "trailersmall2",
    "deathbike", "deathbike2", "deathbike3", "oppressor", "oppressor2", "blazer5",
    "bruiser", "bruiser2", "bruiser3", "brutus", "brutus2", "brutus3", "dune2", "dune3",
    "dune4", "dune5", "insurgent", "insurgent2", "insurgent3", "marshall", "monster",
    "monster3", "monster4", "monster5", "menacer", "nightshark", "technical", "technical2",
    "technical3", "zhaba", "avenger", "avenger2", "besra", "blimp", "blimp2", "blimp3",
    "bombushka", "cargoplane", "hydra", "jet", "lazer", "molotok", "nokota", "pyro",
    "rogue", "starling", "strikeforce", "titan", "volatol", "alkonost", "baller6",
    "squaddie", "brickade", "pbus2", "rallytruck", "tourbus", "wastelander", "zr380",
    "zr3802", "zr3803", "toreador", "vigilante", "armytanker", "armytrailer",
    "armytrailer2", "baletrailer", "boattrailer", "cablecar", "docktrailer",
    "freighttrailer", "graintrailer", "proptrailer", "raketrailer", "tr2", "tr3", "tr4",
    "trflat", "tvtrailer", "tanker", "tanker2", "trailerlarge", "trailerlogs",
    "trailersmall", "trailers", "trailers2", "trailers3", "trailers4", "freight",
    "freightcar", "freightcont1", "freightcont2", "freightgrain", "metrotrain",
    "tankercar", "voltic2", "boxville5",
  ],
  WhiteListedVehicles: [],
  VehiclesLimitIn5Seconds: 10,
  VehicleWindowMs: 5_000,
  DeleteVehicleOnDestroy: false,
  NoCarKill: false,
  LogVehicleSpawnsToConsole: true,
  BlackListedPeds: [],
  WhiteListedPeds: [],
  PedsLimitIn5Seconds: 10,
  PedWindowMs: 5_000,
  DisableNPCPopulation: false,
  LogPedSpawnsToConsole: true,
  BlackListedObjects: [],
  WhiteListedObjects: [],
  ObjectsLimitIn5Seconds: 15,
  ObjectWindowMs: 5_000,
  LogObjectSpawnsToConsole: true,
  BlackListedExplosions: [
    0, 1, 2, 3, 4, 5, 18, 19, 20, 21, 25, 26, 29, 32, 33, 35, 36, 37,
    40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56,
    57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73,
    74, 75, 76, 77, 80, 81, 82,
  ],
  ExplosionsLimitIn5Seconds: 5,
  ExplosionWindowMs: 5_000,
  CancelAllExplosions: false,
  CancelAllFires: false,
  LogExplosionSpawnsToConsole: true,
  WhiteListedParticles: [],
  MaxParticleScale: 10,
  LogParticleSpawnsToConsole: true,
  SuspiciousDropReasons: ["kekhack", "poppedRuntime == runtime"],
  ChatPayloadFragments: ["<", "img", "src"],
});

export const LEGACY_POLICY_GROUPS = [
  { title: "Legacy events", fields: ["ClientReviveEvent", "IgnoredEvents", "IgnoredExecutionPatterns"] },
  { title: "Legacy weapons and projectiles", fields: ["AddonWeapons", "BlackListedWeapons", "WhiteListedProjectiles", "ProjectilesLimitIn5Seconds", "ProjectileWindowMs", "LogProjectileSpawnsToConsole"] },
  { title: "Legacy vehicles", fields: ["BlackListedVehicles", "WhiteListedVehicles", "VehiclesLimitIn5Seconds", "VehicleWindowMs", "DeleteVehicleOnDestroy", "NoCarKill", "LogVehicleSpawnsToConsole"] },
  { title: "Legacy peds", fields: ["BlackListedPeds", "WhiteListedPeds", "PedsLimitIn5Seconds", "PedWindowMs", "DisableNPCPopulation", "LogPedSpawnsToConsole"] },
  { title: "Legacy objects", fields: ["BlackListedObjects", "WhiteListedObjects", "ObjectsLimitIn5Seconds", "ObjectWindowMs", "LogObjectSpawnsToConsole"] },
  { title: "Legacy explosions", fields: ["BlackListedExplosions", "ExplosionsLimitIn5Seconds", "ExplosionWindowMs", "CancelAllExplosions", "CancelAllFires", "LogExplosionSpawnsToConsole"] },
  { title: "Legacy particles", fields: ["WhiteListedParticles", "MaxParticleScale", "LogParticleSpawnsToConsole"] },
  { title: "Legacy special paths", fields: ["SuspiciousDropReasons", "ChatPayloadFragments"] },
] as const satisfies ReadonlyArray<{ title: string; fields: ReadonlyArray<keyof LegacyDetectionPolicy> }>;

const OWN = Object.prototype.hasOwnProperty;

function copyDefaultValue(value: LegacyDetectionPolicyValue): LegacyDetectionPolicyValue {
  if (!Array.isArray(value)) return value;
  return value.length > 0 && typeof value[0] === "number"
    ? [...(value as number[])]
    : [...(value as string[])];
}

export function defaultLegacyDetectionPolicy(): LegacyDetectionPolicy {
  return Object.fromEntries(
    Object.entries(DEFAULT_LEGACY_DETECTION_POLICY).map(([key, value]) => [key, copyDefaultValue(value)])
  ) as LegacyDetectionPolicy;
}

export function isLegacyDetectionPolicy(value: unknown): value is LegacyDetectionPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const expectedKeys = Object.keys(DEFAULT_LEGACY_DETECTION_POLICY);
  if (Object.keys(input).length !== expectedKeys.length) return false;

  for (const key of expectedKeys) {
    if (!OWN.call(input, key)) return false;
    const expected = DEFAULT_LEGACY_DETECTION_POLICY[key as keyof LegacyDetectionPolicy];
    const candidate = input[key];
    if (typeof expected === "boolean") {
      if (typeof candidate !== "boolean") return false;
    } else if (typeof expected === "number") {
      if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate < 0 || candidate > 600_000) return false;
      if ((key.endsWith("LimitIn5Seconds") || key.endsWith("WindowMs")) && candidate < 1) return false;
    } else if (typeof expected === "string") {
      if (typeof candidate !== "string" || candidate.length > 256) return false;
    } else if (Array.isArray(expected)) {
      if (!Array.isArray(candidate) || candidate.length > 512) return false;
      const numberList = expected.length > 0 && typeof expected[0] === "number";
      if (numberList) {
        if (candidate.some((entry) => !Number.isSafeInteger(entry) || entry < -2_147_483_648 || entry > 4_294_967_295)) return false;
      } else if (candidate.some((entry) => typeof entry !== "string" || entry.length < 1 || entry.length > 128)) {
        return false;
      }
    }
  }
  return true;
}

export function toLegacyDetectionPolicy(settings: unknown): LegacyDetectionPolicy {
  const input = settings && typeof settings === "object" && !Array.isArray(settings)
    ? (settings as Record<string, unknown>).LegacyDetectionPolicy
    : undefined;
  return isLegacyDetectionPolicy(input) ? {
    ...input,
    ...Object.fromEntries(Object.entries(input).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value])),
  } as LegacyDetectionPolicy : defaultLegacyDetectionPolicy();
}

export const LEGACY_LIST_REQUIREMENTS = [
  ["WeaponBlacklist", "BlackListedWeapons"],
  ["ProjectileWhitelist", "WhiteListedProjectiles"],
  ["VehicleBlacklist", "BlackListedVehicles"],
  ["VehicleWhitelist", "WhiteListedVehicles"],
  ["PedBlacklist", "BlackListedPeds"],
  ["PedWhitelist", "WhiteListedPeds"],
  ["ObjectBlacklist", "BlackListedObjects"],
  ["ObjectWhitelist", "WhiteListedObjects"],
  ["ExplosionBlacklist", "BlackListedExplosions"],
  ["ParticleWhitelist", "WhiteListedParticles"],
] as const satisfies ReadonlyArray<readonly [string, keyof LegacyDetectionPolicy]>;

export type LegacyDetectionPolicyCompatibilityIssue = {
  toggle: (typeof LEGACY_LIST_REQUIREMENTS)[number][0];
  listKey: (typeof LEGACY_LIST_REQUIREMENTS)[number][1];
};

export function legacyDetectionPolicyCompatibilityIssues(
  configuration: Record<string, boolean>,
  policy: LegacyDetectionPolicy,
): LegacyDetectionPolicyCompatibilityIssue[] {
  if (configuration.LegacyDetectionSuite !== true) return [];
  const issues: LegacyDetectionPolicyCompatibilityIssue[] = [];
  for (const [toggle, listKey] of LEGACY_LIST_REQUIREMENTS) {
    const values = policy[listKey];
    if (configuration[toggle] === true && (!Array.isArray(values) || values.length === 0)) {
      issues.push({ toggle, listKey });
    }
  }
  return issues;
}

/** Returns a safe snapshot without inventing blacklist/allowlist entries. This is used by the
 * dashboard to repair older or unfinished drafts: only the list-dependent legacy switches are
 * disarmed, while stable detections and the legacy rollout master keep their selected state. */
export function disableLegacyDetectionsWithEmptyLists(
  configuration: Record<string, boolean>,
  policy: LegacyDetectionPolicy,
): { configuration: Record<string, boolean>; disabled: LegacyDetectionPolicyCompatibilityIssue[] } {
  const disabled = legacyDetectionPolicyCompatibilityIssues(configuration, policy);
  if (disabled.length === 0) return { configuration, disabled };
  return {
    configuration: {
      ...configuration,
      ...Object.fromEntries(disabled.map(({ toggle }) => [toggle, false])),
    },
    disabled,
  };
}

/**
 * Validates the semantic relationship between legacy toggles and their editable lists. An empty
 * allowlist would reject every matching game event, while an empty blacklist would only create a
 * misleading enabled switch. The relationship matters only while the rollout master is armed.
 */
export function legacyDetectionPolicyCompatibilityErrors(
  configuration: Record<string, boolean>,
  policy: LegacyDetectionPolicy,
): string[] {
  return legacyDetectionPolicyCompatibilityIssues(configuration, policy)
    .map(({ toggle, listKey }) => `${toggle}_requires_${listKey}`);
}
