import Redis from "ioredis";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const publisher = new Redis(REDIS_URL);

/** Same channel convention as apps/server/src/realtime/hub.ts, so the dashboard's WebSocket
 *  hub (a separate process) picks these up and forwards them to connected browsers. */
export function publishLicenseEvent(licenseId: string, event: Record<string, unknown>) {
  publisher.publish(`license:${licenseId}:events`, JSON.stringify(event)).catch((err) => {
    console.error("Failed to publish realtime event", err);
  });
}
