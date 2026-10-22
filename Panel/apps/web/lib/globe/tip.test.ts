import { describe, expect, it } from "vitest";

import type { GlobePlayer } from "@/lib/types";

import { AREA_TEXT, tipContent, vpnNote } from "./tip";

const NOW = 1_800_000_000_000;

function player(name: string, country: string, joinedAgo = 120_000): GlobePlayer {
  return { license: `license:${name}`, name, country, lat: 0, lon: 0, vpn: null, joinedAt: NOW - joinedAgo, recent: true, online: true };
}

describe("tipContent", () => {
  it("describes one player with the size of the area, never a position", () => {
    const content = tipContent([player("Kaan", "DE")], NOW);
    expect(content).toEqual({
      kind: "single",
      name: "Kaan",
      country: "DE",
      area: `Germany · ${AREA_TEXT}`,
      joined: "joined 2 min ago",
    });
    expect(AREA_TEXT).toBe("approximate area, ±5 km");
  });

  it("summarises overlapping circles by country, at most four rows", () => {
    const members = [
      ...Array.from({ length: 3 }, (_, index) => player(`d${index}`, "DE")),
      player("a", "AT"),
      player("b", "CH"),
      player("c", "FR"),
      player("t", "TR"),
    ];
    const content = tipContent(members, NOW);
    expect(content.kind).toBe("multi");
    if (content.kind !== "multi") return;
    expect(content.title).toBe("7 players");
    expect(content.rows).toHaveLength(4);
    expect(content.rows[0]).toEqual({ country: "DE", label: "Germany · 3" });
    expect(content.hint).toBe("click to zoom in");
  });
});

describe("vpnNote", () => {
  it("speaks of one player or of several", () => {
    expect(vpnNote(1)).toBe("The player is using a VPN");
    expect(vpnNote(3)).toBe("3 players are using a VPN");
  });
});
