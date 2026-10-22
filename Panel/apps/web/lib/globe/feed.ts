import { GLOBE_RECENT_JOIN_WINDOW_MS, type GlobePlayer } from "@/lib/types";

/** How far the server's clock is ahead of this browser's, measured when a snapshot arrived. */
export function clockOffset(serverNow: number, receivedAt: number): number {
  return serverNow - receivedAt;
}

/**
 * The players still inside their own 15 minutes, newest first. Each player is judged by the moment
 * the Panel first saw them on the game server and by the server's clock, so nobody leaves the list
 * early or late because a dashboard was opened at some other time, and nobody is cleared in a batch.
 */
export function recentJoins(players: GlobePlayer[], serverNow: number): GlobePlayer[] {
  return players
    .filter((player) => player.recent && serverNow - player.joinedAt < GLOBE_RECENT_JOIN_WINDOW_MS)
    .sort((a, b) => b.joinedAt - a.joinedAt);
}

export function timeAgo(serverNow: number, joinedAt: number): string {
  const seconds = Math.max(0, (serverNow - joinedAt) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

/** A join pulses on the map for its first few seconds. */
export const FRESH_JOIN_MS = 6500;

export function isFreshJoin(serverNow: number, joinedAt: number): boolean {
  return serverNow - joinedAt < FRESH_JOIN_MS;
}
