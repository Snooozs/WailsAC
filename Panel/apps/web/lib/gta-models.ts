import vehiclesData from "./gta-models-data/vehicles.json";
import pedsData from "./gta-models-data/peds.json";
import weaponsData from "./gta-models-data/weapons.json";
import objectsData from "./gta-models-data/objects.json";
import { GTA_EXPLOSIONS } from "./gta-explosions";

export type GtaModelCategory = "vehicles" | "peds" | "weapons" | "objects" | "explosions";

export type GtaModel = { name: string; category: GtaModelCategory; hash: string };

/**
 * Full GTA V model/spawn-code database — ported verbatim from the old project
 * (WailsAC/Panel/apps/web/src/models/*.json), which had already collected and verified real
 * joaat hashes for every vehicle/ped/weapon/object in the game (~13.6k entries total). Reusing
 * their exact name→hash pairs instead of recomputing via joaat: it's the same deterministic
 * algorithm either way, but reusing verified data removes any doubt for edge cases and is the
 * literal "take exactly what the old project had" ask.
 */

// Stored as decimal signed-int32 strings (e.g. "-1960214796") — convert to the 0x-hex form used
// throughout this tool's UI (and how FiveM devs usually write hashes in Lua configs).
function decimalHashToHex(decimal: string): string {
  const unsigned = Number(decimal) >>> 0;
  return `0x${unsigned.toString(16).toUpperCase().padStart(8, "0")}`;
}

function toModels(data: Record<string, string>, category: GtaModelCategory): GtaModel[] {
  return Object.entries(data).map(([name, hash]) => ({ name, category, hash: decimalHashToHex(hash) }));
}

export const GTA_MODELS: GtaModel[] = [
  ...toModels(vehiclesData as Record<string, string>, "vehicles"),
  ...toModels(pedsData as Record<string, string>, "peds"),
  ...toModels(weaponsData as Record<string, string>, "weapons"),
  ...toModels(objectsData as Record<string, string>, "objects"),
  // Explosion type IDs aren't joaat hashes — natives take the raw numeric ID directly.
  ...GTA_EXPLOSIONS.map((e) => ({ name: e.name, category: "explosions" as const, hash: String(e.value) })),
];
