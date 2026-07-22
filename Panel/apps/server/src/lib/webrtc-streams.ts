import Redis from "ioredis";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const STREAM_TTL_SECONDS = 6 * 60 * 60;
const redis = new Redis(REDIS_URL);

type WebrtcStreamAuthorization = {
  licenseId: string;
  playerId: number;
  requestedByUserId: string;
};

function streamKey(licenseId: string, streamId: string): string {
  return `license:${licenseId}:webrtc-stream:${streamId}`;
}

function streamIndexKey(licenseId: string, playerId: number): string {
  return `license:${licenseId}:webrtc-streams:${playerId}`;
}

export async function authorizeWebrtcStream(
  licenseId: string,
  streamId: string,
  playerId: number,
  requestedByUserId: string,
): Promise<boolean> {
  const key = streamKey(licenseId, streamId);
  const indexKey = streamIndexKey(licenseId, playerId);
  const value = JSON.stringify({ licenseId, playerId, requestedByUserId } satisfies WebrtcStreamAuthorization);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAt = nowSeconds + STREAM_TTL_SECONDS;
  const result = await redis.eval(
    [
      "redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[2])",
      "if redis.call('ZCARD', KEYS[2]) >= 3 then return 0 end",
      "if not redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[4], 'NX') then return -1 end",
      "redis.call('ZADD', KEYS[2], ARGV[3], ARGV[5])",
      "redis.call('EXPIRE', KEYS[2], ARGV[4])",
      "return 1",
    ].join("\n"),
    2,
    key,
    indexKey,
    value,
    nowSeconds,
    expiresAt,
    STREAM_TTL_SECONDS,
    streamId,
  );
  return result === 1;
}

export async function hasWebrtcStreamAuthorization(
  licenseId: string,
  streamId: string,
  playerId: number,
  requestedByUserId: string,
): Promise<boolean> {
  const key = streamKey(licenseId, streamId);
  const raw = await redis.get(key);
  if (!raw) return false;

  try {
    const parsed = JSON.parse(raw) as Partial<WebrtcStreamAuthorization>;
    if (
      parsed.licenseId !== licenseId ||
      parsed.playerId !== playerId ||
      parsed.requestedByUserId !== requestedByUserId
    ) {
      return false;
    }
  } catch {
    await redis.del(key);
    return false;
  }
  return true;
}

export async function revokeWebrtcStream(
  licenseId: string,
  streamId: string,
  playerId: number,
  requestedByUserId: string,
): Promise<boolean> {
  const key = streamKey(licenseId, streamId);
  const raw = await redis.get(key);
  if (!raw) return false;

  try {
    const parsed = JSON.parse(raw) as Partial<WebrtcStreamAuthorization>;
    if (
      parsed.licenseId !== licenseId ||
      parsed.playerId !== playerId ||
      parsed.requestedByUserId !== requestedByUserId
    ) {
      return false;
    }
  } catch {
    await redis.del(key);
    return false;
  }

  const deleted = await redis.eval(
    [
      "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end",
      "redis.call('DEL', KEYS[1])",
      "redis.call('ZREM', KEYS[2], ARGV[2])",
      "return 1",
    ].join("\n"),
    2,
    key,
    streamIndexKey(licenseId, playerId),
    raw,
    streamId,
  );
  return deleted === 1;
}
