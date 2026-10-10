import Redis from "ioredis";
import { z } from "zod";

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:56379");

const liveTargetSchema = z.object({
  id: z.number().int().min(1).max(65_535),
  license: z.string().min(1).max(256),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
}).passthrough();

const liveSnapshotSchema = z.array(liveTargetSchema).max(512);

export type LivePlayerTarget = {
  playerId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
};

type LiveTarget = z.infer<typeof liveTargetSchema>;

async function readLiveSnapshot(licenseId: string): Promise<LiveTarget[]> {
  const raw = await redis.get(`license:${licenseId}:live-players`);
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const snapshot = liveSnapshotSchema.safeParse(value);
  return snapshot.success ? snapshot.data : [];
}

function toLivePlayerTarget(player: LiveTarget): LivePlayerTarget {
  return {
    playerId: player.id,
    playerLicense: player.license,
    connectionEpoch: player.connectionEpoch,
    resourceBootId: player.resourceBootId,
  };
}

export async function resolveLivePlayerTarget(
  licenseId: string,
  playerId: number
): Promise<LivePlayerTarget | null> {
  const player = (await readLiveSnapshot(licenseId)).find((candidate) => candidate.id === playerId);
  return player ? toLivePlayerTarget(player) : null;
}

/** Every live connection of the license. Ban handling uses this to find a banned player by
 * identity, not by the serverId a Multistream page happens to show. */
export async function listLivePlayerTargets(licenseId: string): Promise<LivePlayerTarget[]> {
  return (await readLiveSnapshot(licenseId)).map(toLivePlayerTarget);
}

export function matchesLivePlayerTarget(
  target: LivePlayerTarget,
  expected: {
    playerId: number;
    playerLicense: string;
    connectionEpoch: number;
    resourceBootId: string;
  }
): boolean {
  return (
    target.playerId === expected.playerId
    && target.playerLicense === expected.playerLicense
    && target.connectionEpoch === expected.connectionEpoch
    && target.resourceBootId === expected.resourceBootId
  );
}
