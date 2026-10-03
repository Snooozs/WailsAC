import vehiclesData from "./gta-models-data/vehicles.json";
import pedsData from "./gta-models-data/peds.json";
import weaponsData from "./gta-models-data/weapons.json";
import objectsData from "./gta-models-data/objects.json";
import { GTA_EXPLOSIONS } from "./gta-explosions";
import { toModels, type GtaModel } from "./gta-model-lookup";

export { formatGtaHash, formatGtaModelName, getGtaModel, type GtaModel, type GtaModelCategory } from "./gta-model-lookup";

/**
 * Full GTA V model/spawn-code database — ported verbatim from the old project
 * (WailsAC/Panel/apps/web/src/models/*.json), which had already collected and verified real
 * joaat hashes for every vehicle/ped/weapon/object in the game (~13.6k entries total). Reusing
 * their exact name→hash pairs instead of recomputing via joaat: it's the same deterministic
 * algorithm either way, but reusing verified data removes any doubt for edge cases and is the
 * literal "take exactly what the old project had" ask.
 *
 * Only the Models page needs all of it. Pages that just resolve a live player's weapon or vehicle
 * import gta-model-lookup.ts directly, so this data stays out of their bundle.
 */
export const GTA_MODELS: GtaModel[] = [
  ...toModels(vehiclesData as Record<string, string>, "vehicles"),
  ...toModels(pedsData as Record<string, string>, "peds"),
  ...toModels(weaponsData as Record<string, string>, "weapons"),
  ...toModels(objectsData as Record<string, string>, "objects"),
  // Explosion type IDs aren't joaat hashes — natives take the raw numeric ID directly.
  ...GTA_EXPLOSIONS.map((e) => ({ name: e.name, category: "explosions" as const, hash: String(e.value) })),
];

/** All the ways FiveM devs actually write a hash in Lua configs — GTA_MODELS only stores the hex
 *  form, the other two are cheap to derive from it rather than storing three copies per entry. */
export function gtaHashFormats(hash: string): { hex: string; decimalUnsigned: string; decimalSigned: string } {
  const unsigned = Number(hash) >>> 0;
  return {
    hex: hash,
    decimalUnsigned: String(unsigned),
    decimalSigned: String(unsigned | 0),
  };
}

/**
 * Ported from the old project (WailsAC/Panel/apps/web/src/components/model-card.tsx) — never a
 * bundled asset, always a live hotlink to FiveM's own official docs site (vehicles/peds/weapons)
 * or gta-objects.xyz (a community-maintained prop gallery, for objects). Nothing is stored or
 * redistributed by us, so this sidesteps the Rockstar-asset-hosting concern entirely. Explosions
 * have no image source (they're type IDs, not real models) — callers should skip rendering an
 * <img> for that category.
 */
export function gtaModelImageUrl(model: GtaModel): string | null {
  const name = model.name.toLowerCase();
  switch (model.category) {
    case "vehicles":
      return `https://docs.fivem.net/vehicles/${name}.webp`;
    case "peds":
      return `https://docs.fivem.net/peds/${name}.webp`;
    case "weapons":
      return `https://docs.fivem.net/weapons/${model.name.toUpperCase()}.png`;
    case "objects":
      return `https://gta-objects.xyz/gallery/objects/${name}.jpg`;
    case "explosions":
      return null;
  }
}
