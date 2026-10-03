import vehiclesData from "./gta-models-data/vehicles.json";
import weaponsData from "./gta-models-data/weapons.json";

export type GtaModelCategory = "vehicles" | "peds" | "weapons" | "objects" | "explosions";

export type GtaModel = { name: string; category: GtaModelCategory; hash: string };

// Stored as decimal signed-int32 strings (e.g. "-1960214796") — convert to the 0x-hex form used
// throughout this tool's UI (and how FiveM devs usually write hashes in Lua configs).
function decimalHashToHex(decimal: string): string {
  const unsigned = Number(decimal) >>> 0;
  return `0x${unsigned.toString(16).toUpperCase().padStart(8, "0")}`;
}

export function toModels(data: Record<string, string>, category: GtaModelCategory): GtaModel[] {
  return Object.entries(data).map(([name, hash]) => ({ name, category, hash: decimalHashToHex(hash) }));
}

function normalizeGtaHash(hash: string | number): string | null {
  const numeric = Number(hash);
  if (!Number.isFinite(numeric)) return null;
  return `0x${(numeric >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
}

// Live player rows only ever name a weapon or a vehicle. Keeping this lookup apart from the full
// model database (gta-models.ts, ~13.6k entries incl. 431 KB of objects) keeps that data out of
// the players page bundle, and the hash index replaces a linear scan per row on every live tick.
type LookupCategory = "weapons" | "vehicles";

const LOOKUP_DATA: Record<LookupCategory, Record<string, string>> = {
  weapons: weaponsData as Record<string, string>,
  vehicles: vehiclesData as Record<string, string>,
};

const lookupIndex = new Map<LookupCategory, Map<string, GtaModel>>();

function indexFor(category: LookupCategory): Map<string, GtaModel> {
  let index = lookupIndex.get(category);
  if (!index) {
    index = new Map();
    // First entry wins, same as the Array.find this replaces.
    for (const model of toModels(LOOKUP_DATA[category], category)) if (!index.has(model.hash)) index.set(model.hash, model);
    lookupIndex.set(category, index);
  }
  return index;
}

export function getGtaModel(hash: string | number | undefined, category: LookupCategory): GtaModel | undefined {
  if (hash === undefined) return undefined;
  const normalized = normalizeGtaHash(hash);
  if (!normalized) return undefined;
  return indexFor(category).get(normalized);
}

export function formatGtaHash(hash: string | number | undefined): string {
  if (hash === undefined) return "—";
  return normalizeGtaHash(hash) ?? String(hash);
}

export function formatGtaModelName(model: GtaModel | undefined): string | undefined {
  if (!model) return undefined;
  const rawName = model.name.replace(/^WEAPON_/, "").replace(/[_-]+/g, " ").toLowerCase();
  return rawName.replace(/\b\w/g, (character) => character.toUpperCase());
}
