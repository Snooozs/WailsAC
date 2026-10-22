import type { GlobePlayer, GlobeStats } from "@/lib/types";

export type StatView = "players" | "bans" | "kicks";

export const STAT_VIEWS: Record<StatView, { tab: string; label: string; unit: string; color: string }> = {
  players: { tab: "Player stats", label: "Online players", unit: "joins", color: "oklch(.6 .17 26)" },
  bans: { tab: "Bans", label: "Bans", unit: "bans", color: "oklch(.58 .2 27)" },
  kicks: { tab: "Kicks", label: "Kicks", unit: "kicks", color: "oklch(.8 .15 75)" },
};

export function seriesFor(stats: GlobeStats | undefined, view: StatView): number[] {
  if (!stats) return Array.from({ length: 24 }, () => 0);
  return stats.hours.map((hour) => hour[view]);
}

/** "HH:00" in the viewer's time zone, from the start of the hour the server reported. */
export function hourLabel(start: number): string {
  return `${String(new Date(start).getHours()).padStart(2, "0")}:00`;
}

export function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** The online players per country, largest first, with the share of all online players. */
export function topCountries(players: GlobePlayer[], limit = 5): { country: string; count: number; percent: number }[] {
  const online = players.filter((player) => player.online);
  const counts = new Map<string, number>();
  for (const player of online) counts.set(player.country, (counts.get(player.country) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([country, count]) => ({ country, count, percent: Math.round((count / online.length) * 100) }));
}

export const CHART = { width: 264, height: 86, x0: 5.5, dx: 11, top: 8, base: 58 } as const;

export function chartX(index: number): number {
  return CHART.x0 + CHART.dx * index;
}

/** The value range one view is drawn against: the player line floats, the bars and dots start at zero. */
export function chartRange(view: StatView, data: number[]): { lo: number; hi: number } {
  const max = Math.max(0, ...data);
  if (view === "players") {
    const min = Math.min(...(data.length ? data : [0]));
    return { lo: min - 4, hi: max + 4 };
  }
  return { lo: 0, hi: Math.max(3, max) };
}

export function chartY(value: number, range: { lo: number; hi: number }): number {
  return CHART.base - ((value - range.lo) / (range.hi - range.lo)) * (CHART.base - CHART.top);
}

/** The SVG path of the player line, "M x y L x y ...". */
export function linePath(data: number[], range: { lo: number; hi: number }): string {
  return data.map((value, index) => `${index ? "L" : "M"}${chartX(index).toFixed(1)} ${chartY(value, range).toFixed(1)}`).join(" ");
}

/** Which hour a pointer position (in chart units) is over, or null outside the axis. */
export function hourAt(x: number): number | null {
  const index = Math.floor((x - (CHART.x0 - CHART.dx / 2)) / CHART.dx);
  return index >= 0 && index < 24 ? index : null;
}
