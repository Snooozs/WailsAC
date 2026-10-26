import Redis from "ioredis";
import { INGAME_TURN_KEY, INGAME_TURN_REFRESH_MS, INGAME_TURN_TTL_SECONDS } from "@wails/types";
import { generateTurnCredentials } from "./turn-credentials.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";

/**
 * In-game multistream viewers sit on a game client, not behind a dashboard login, so they cannot
 * call /webrtc/* here. ingress-api hands them the credentials stored under INGAME_TURN_KEY instead.
 * The credentials expire with the key (one hour, the coturn username TTL), so a leaked set is useless
 * soon after, and the secret that signs them never leaves this process.
 */
export function startIngameTurnPublisher(): void {
  const redis = new Redis(REDIS_URL);
  const publish = async () => {
    const credentials = generateTurnCredentials();
    if (!credentials) return;
    try {
      await redis.set(INGAME_TURN_KEY, JSON.stringify(credentials), "EX", INGAME_TURN_TTL_SECONDS);
    } catch (error) {
      console.warn("Could not store in-game TURN credentials", error);
    }
  };
  void publish();
  setInterval(() => void publish(), INGAME_TURN_REFRESH_MS).unref();
}
