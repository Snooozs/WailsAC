import { fitsUtf8Bytes } from "./utf8.ts";
import { LEGACY_POLICY_WIRE_LIMITS } from "./wire-limits.ts";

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
  BlackListedAnimations: string[];
  LuaMenuWhitelist: string[];
  FreeCamWhitelist: string[];
  /** -1 preserves the existing 50% margin; otherwise extra km/h above the model maximum. */
  VehicleSpeedToleranceKmh: number;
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
  // Known crasher/griefing props. WaveShield keeps this as a separate always-on list that ignores
  // its own blacklist switch; Wails ships it as the default value of the owner-editable list
  // instead, because every gameplay detection here is controlled by exactly one Panel switch and
  // an unconditional ban path would be the one exception to that. Practical effect is the same for
  // a fresh license and the owner can still curate it. Without this the switch could not even be
  // enabled: an empty list disarms it (LEGACY_LIST_REQUIREMENTS).
  BlackListedObjects: [
    "h4_prop_bush_buddleia_low_01", "h4_prop_bush_fern_tall_cc", "prop_container_hole",
    "prop_sub_trans_02a", "prop_fragtest_cnst_01", "prop_fragtest_cnst_02",
    "prop_fragtest_cnst_04", "prop_fragtest_cnst_05", "prop_fragtest_cnst_06",
    "prop_fragtest_cnst_06b", "prop_fragtest_cnst_07", "prop_fragtest_cnst_08",
    "prop_fragtest_cnst_08b", "prop_fragtest_cnst_08c", "prop_fragtest_cnst_09",
    "prop_fragtest_cnst_09b", "prop_fragtest_cnst_10", "prop_fragtest_cnst_11",
    "p_spinning_anus_s", "prop_ld_bomb_anim", "prop_temp_carrier",
    "stt_prop_stunt_bblock_huge_01", "stt_prop_stunt_bblock_huge_02",
    "stt_prop_stunt_bblock_huge_03", "stt_prop_stunt_bblock_huge_04",
    "stt_prop_stunt_bblock_huge_05", "stt_prop_stunt_bblock_hump_01",
    "stt_prop_stunt_bblock_hump_02", "stt_prop_stunt_bblock_lrg1", "stt_prop_stunt_bblock_lrg2",
    "stt_prop_stunt_bblock_lrg3", "stt_prop_stunt_bblock_mdm1", "stt_prop_stunt_bblock_mdm2",
    "stt_prop_stunt_bblock_mdm3", "stt_prop_stunt_bblock_qp", "stt_prop_stunt_bblock_qp2",
    "stt_prop_stunt_bblock_qp3", "stt_prop_stunt_bblock_sml1", "stt_prop_stunt_bblock_sml2",
    "stt_prop_stunt_bblock_sml3", "stt_prop_stunt_bblock_xl1", "stt_prop_stunt_bblock_xl2",
    "stt_prop_stunt_bblock_xl3", "stt_prop_stunt_bowling_ball", "stt_prop_stunt_bowling_pin",
    "stt_prop_stunt_bowlpin_stand", "stt_prop_stunt_domino", "stt_prop_stunt_jump15",
    "stt_prop_stunt_jump30", "stt_prop_stunt_jump45", "stt_prop_stunt_jump_l",
    "stt_prop_stunt_jump_lb", "stt_prop_stunt_jump_loop", "stt_prop_stunt_jump_m",
    "stt_prop_stunt_jump_mb", "stt_prop_stunt_jump_s", "stt_prop_stunt_jump_sb",
    "stt_prop_stunt_landing_zone_01", "stt_prop_stunt_ramp", "stt_prop_stunt_soccer_ball",
    "stt_prop_stunt_soccer_goal", "stt_prop_stunt_soccer_lball", "stt_prop_stunt_soccer_sball",
    "stt_prop_stunt_target", "stt_prop_stunt_target_small", "stt_prop_stunt_track_bumps",
    "stt_prop_stunt_track_cutout", "stt_prop_stunt_track_dwlink",
    "stt_prop_stunt_track_dwlink_02", "stt_prop_stunt_track_dwsh15",
    "stt_prop_stunt_track_dwshort", "stt_prop_stunt_track_dwslope15",
    "stt_prop_stunt_track_dwslope30", "stt_prop_stunt_track_dwslope45",
    "stt_prop_stunt_track_dwturn", "stt_prop_stunt_track_dwuturn", "stt_prop_stunt_track_exshort",
    "stt_prop_stunt_track_fork", "stt_prop_stunt_track_funlng", "stt_prop_stunt_track_funnel",
    "stt_prop_stunt_track_hill", "stt_prop_stunt_track_hill2", "stt_prop_stunt_track_jump",
    "stt_prop_stunt_track_link", "stt_prop_stunt_track_otake", "stt_prop_stunt_track_sh15",
    "stt_prop_stunt_track_sh30", "stt_prop_stunt_track_sh45", "stt_prop_stunt_track_sh45_a",
    "stt_prop_stunt_track_short", "stt_prop_stunt_track_slope15", "stt_prop_stunt_track_slope30",
    "stt_prop_stunt_track_slope45", "stt_prop_stunt_track_st_01", "stt_prop_stunt_track_st_02",
    "stt_prop_stunt_track_start", "stt_prop_stunt_track_start_02",
    "stt_prop_stunt_track_straight", "stt_prop_stunt_track_straightice",
    "stt_prop_stunt_track_turn", "stt_prop_stunt_track_turnice", "stt_prop_stunt_track_uturn",
    "stt_prop_stunt_tube_crn", "stt_prop_stunt_tube_crn2", "stt_prop_stunt_tube_crn_15d",
    "stt_prop_stunt_tube_crn_30d", "stt_prop_stunt_tube_crn_5d", "stt_prop_stunt_tube_cross",
    "stt_prop_stunt_tube_end", "stt_prop_stunt_tube_ent", "stt_prop_stunt_tube_fn_01",
    "stt_prop_stunt_tube_fn_02", "stt_prop_stunt_tube_fn_03", "stt_prop_stunt_tube_fn_04",
    "stt_prop_stunt_tube_fn_05", "stt_prop_stunt_tube_fork", "stt_prop_stunt_tube_gap_01",
    "stt_prop_stunt_tube_gap_02", "stt_prop_stunt_tube_gap_03", "stt_prop_stunt_tube_hg",
    "stt_prop_stunt_tube_jmp", "stt_prop_stunt_tube_jmp2", "stt_prop_stunt_tube_l",
    "stt_prop_stunt_tube_m", "stt_prop_stunt_tube_qg", "stt_prop_stunt_tube_s",
    "stt_prop_stunt_tube_speed", "stt_prop_stunt_tube_speeda", "stt_prop_stunt_tube_speedb",
    "stt_prop_stunt_tube_xs", "stt_prop_stunt_tube_xxs", "stt_prop_stunt_wideramp",
    "stt_prop_ramp_adj_flip_m", "stt_prop_ramp_adj_flip_mb", "stt_prop_ramp_adj_flip_s",
    "stt_prop_ramp_adj_flip_sb", "stt_prop_ramp_adj_hloop", "stt_prop_ramp_adj_loop",
    "stt_prop_ramp_jump_l", "stt_prop_ramp_jump_m", "stt_prop_ramp_jump_s",
    "stt_prop_ramp_jump_xl", "stt_prop_ramp_jump_xs", "stt_prop_ramp_jump_xxl",
    "stt_prop_ramp_multi_loop_rb", "stt_prop_ramp_spiral_l", "stt_prop_ramp_spiral_l_l",
    "stt_prop_ramp_spiral_l_m", "stt_prop_ramp_spiral_l_s", "stt_prop_ramp_spiral_l_xxl",
    "stt_prop_ramp_spiral_m", "stt_prop_ramp_spiral_s", "stt_prop_ramp_spiral_xxl",
    "stt_prop_wallride_01", "stt_prop_wallride_01b", "stt_prop_wallride_02",
    "stt_prop_wallride_02b", "stt_prop_wallride_04", "stt_prop_wallride_05",
    "stt_prop_wallride_05b", "stt_prop_wallride_45l", "stt_prop_wallride_45la",
    "stt_prop_wallride_45r", "stt_prop_wallride_45ra", "stt_prop_wallride_90l",
    "stt_prop_wallride_90lb", "stt_prop_wallride_90r", "stt_prop_wallride_90rb",
    "ar_prop_ar_stunt_block_01a", "ar_prop_ar_stunt_block_01b", "ar_prop_ar_tube_2x_crn",
    "ar_prop_ar_tube_2x_crn_15d", "ar_prop_ar_tube_2x_crn_30d", "ar_prop_ar_tube_2x_crn_5d",
    "ar_prop_ar_tube_2x_crn2", "ar_prop_ar_tube_2x_gap_02", "ar_prop_ar_tube_2x_l",
    "ar_prop_ar_tube_2x_m", "ar_prop_ar_tube_2x_s", "ar_prop_ar_tube_2x_speed",
    "ar_prop_ar_tube_2x_xs", "ar_prop_ar_tube_2x_xxs", "ar_prop_ar_tube_4x_crn",
    "ar_prop_ar_tube_4x_crn_15d", "ar_prop_ar_tube_4x_crn_30d", "ar_prop_ar_tube_4x_crn_5d",
    "ar_prop_ar_tube_4x_crn2", "ar_prop_ar_tube_4x_gap_02", "ar_prop_ar_tube_4x_l",
    "ar_prop_ar_tube_4x_m", "ar_prop_ar_tube_4x_s", "ar_prop_ar_tube_4x_speed",
    "ar_prop_ar_tube_4x_xs", "ar_prop_ar_tube_4x_xxs", "ar_prop_ar_tube_crn",
    "ar_prop_ar_tube_crn_15d", "ar_prop_ar_tube_crn_30d", "ar_prop_ar_tube_crn_5d",
    "ar_prop_ar_tube_crn2", "ar_prop_ar_tube_cross", "ar_prop_ar_tube_fork",
    "ar_prop_ar_tube_gap_02", "ar_prop_ar_tube_hg", "ar_prop_ar_tube_jmp", "ar_prop_ar_tube_l",
    "ar_prop_ar_tube_m", "ar_prop_ar_tube_qg", "ar_prop_ar_tube_s", "ar_prop_ar_tube_speed",
    "ar_prop_ar_tube_xs", "ar_prop_ar_tube_xxs", "bkr_prop_biker_tube_crn",
  ],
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
  // "dict|clip" pairs. Empty by default, which disarms ForcedAnimationBlock via
  // LEGACY_LIST_REQUIREMENTS - the owner curates what counts as a forced animation on their
  // server, because every framework ships its own legitimate emote and task dictionaries.
  BlackListedAnimations: [],
  LuaMenuWhitelist: [],
  FreeCamWhitelist: [],
  VehicleSpeedToleranceKmh: -1,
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
  { title: "Forced animations", fields: ["BlackListedAnimations"] },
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

/** Keys whose string or list-entry value is longer than the resource accepts, measured in UTF-8
 * bytes the way server.lua counts them. */
export function legacyDetectionPolicyByteViolations(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const violations: string[] = [];
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    if (typeof candidate === "string") {
      if (!fitsUtf8Bytes(candidate, LEGACY_POLICY_WIRE_LIMITS.stringBytes)) violations.push(key);
    } else if (Array.isArray(candidate)) {
      if (candidate.some((entry) =>
        typeof entry === "string" && !fitsUtf8Bytes(entry, LEGACY_POLICY_WIRE_LIMITS.listEntryBytes))) {
        violations.push(key);
      }
    }
  }
  return violations;
}

/** Stored policies predate the byte check. An overlong list entry is dropped and an overlong string
 * falls back to its default, so the resource never sees a value it would reject. */
function withinWireBytes(policy: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, candidate] of Object.entries(policy)) {
    if (typeof candidate === "string") {
      const fallback = OWN.call(DEFAULT_LEGACY_DETECTION_POLICY, key)
        ? DEFAULT_LEGACY_DETECTION_POLICY[key as keyof LegacyDetectionPolicy]
        : candidate;
      result[key] = fitsUtf8Bytes(candidate, LEGACY_POLICY_WIRE_LIMITS.stringBytes) ? candidate : fallback;
    } else if (Array.isArray(candidate)) {
      result[key] = candidate.filter((entry) =>
        typeof entry !== "string" || fitsUtf8Bytes(entry, LEGACY_POLICY_WIRE_LIMITS.listEntryBytes));
    } else {
      result[key] = candidate;
    }
  }
  return result;
}

export function isLegacyDetectionPolicy(
  value: unknown,
  options: { wireBytes?: boolean } = {},
): value is LegacyDetectionPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (options.wireBytes !== false && legacyDetectionPolicyByteViolations(value).length > 0) return false;
  const input = value as Record<string, unknown>;
  const expectedKeys = Object.keys(DEFAULT_LEGACY_DETECTION_POLICY);
  if (Object.keys(input).some((key) => !OWN.call(DEFAULT_LEGACY_DETECTION_POLICY, key))) return false;

  for (const key of expectedKeys) {
    if (!OWN.call(input, key)) {
      if (key === "LuaMenuWhitelist" || key === "FreeCamWhitelist" || key === "VehicleSpeedToleranceKmh") continue;
      return false;
    }
    const expected = DEFAULT_LEGACY_DETECTION_POLICY[key as keyof LegacyDetectionPolicy];
    const candidate = input[key];
    if (key === "VehicleSpeedToleranceKmh") {
      if (!Number.isInteger(candidate) || Number(candidate) < -1 || Number(candidate) > 500) return false;
      continue;
    }
    if (key === "FreeCamWhitelist") {
      if (!Array.isArray(candidate) || candidate.length > 512
        || candidate.some((entry) => typeof entry !== "string" || entry.length > 128
          || !/^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_]+$/.test(entry))) return false;
      continue;
    }
    if (key === "LuaMenuWhitelist") {
      if (!Array.isArray(candidate) || candidate.length > 512
        || candidate.some((entry) => typeof entry !== "string" || entry.length > 128
          || !/^[a-zA-Z0-9_.:/-]+$/.test(entry))) return false;
      continue;
    }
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
  const stored = settings && typeof settings === "object" && !Array.isArray(settings)
    ? (settings as Record<string, unknown>).LegacyDetectionPolicy
    : undefined;
  const input = stored && typeof stored === "object" && !Array.isArray(stored)
    ? withinWireBytes(stored as Record<string, unknown>)
    : stored;
  return isLegacyDetectionPolicy(input) ? {
    ...defaultLegacyDetectionPolicy(),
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
  ["ForcedAnimationBlock", "BlackListedAnimations"],
] as const satisfies ReadonlyArray<readonly [string, keyof LegacyDetectionPolicy]>;

export type LegacyDetectionPolicyCompatibilityIssue = {
  toggle: (typeof LEGACY_LIST_REQUIREMENTS)[number][0];
  listKey: (typeof LEGACY_LIST_REQUIREMENTS)[number][1];
};

export function legacyDetectionPolicyCompatibilityIssues(
  configuration: Record<string, boolean>,
  policy: LegacyDetectionPolicy,
): LegacyDetectionPolicyCompatibilityIssue[] {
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
 * dashboard to repair older or unfinished drafts by disarming only the affected list-dependent
 * detection switches. */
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
 * misleading enabled switch. Every detection is validated independently.
 */
export function legacyDetectionPolicyCompatibilityErrors(
  configuration: Record<string, boolean>,
  policy: LegacyDetectionPolicy,
): string[] {
  return legacyDetectionPolicyCompatibilityIssues(configuration, policy)
    .map(({ toggle, listKey }) => `${toggle}_requires_${listKey}`);
}
