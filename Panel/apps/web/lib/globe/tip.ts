import { GLOBE_BLUR_RADIUS_KM, type GlobePlayer } from "@/lib/types";

import { countryName } from "./countries";
import { timeAgo } from "./feed";

export type TipContent =
  | { kind: "single"; name: string; country: string; area: string; joined: string }
  | { kind: "multi"; title: string; rows: { country: string; label: string }[]; hint: string };

export const AREA_TEXT = `approximate area, ±${GLOBE_BLUR_RADIUS_KM} km`;

/** What the hover note over a circle says: one player, or the players whose circles overlap. */
export function tipContent(members: GlobePlayer[], serverNow: number): TipContent {
  if (members.length === 1) {
    const player = members[0]!;
    return {
      kind: "single",
      name: player.name,
      country: player.country,
      area: `${countryName(player.country)} · ${AREA_TEXT}`,
      joined: `joined ${timeAgo(serverNow, player.joinedAt)}`,
    };
  }
  const counts = new Map<string, number>();
  for (const member of members) counts.set(member.country, (counts.get(member.country) ?? 0) + 1);
  const rows = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([country, count]) => ({ country, label: `${countryName(country)} · ${count}` }));
  return { kind: "multi", title: `${members.length} players`, rows, hint: "click to zoom in" };
}

/** The note a warning triangle opens. Only players the VPN check flagged are counted. */
export function vpnNote(flagged: number): string {
  return flagged === 1 ? "The player is using a VPN" : `${flagged} players are using a VPN`;
}
