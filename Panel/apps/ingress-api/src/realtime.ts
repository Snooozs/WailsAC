import Redis from "ioredis";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const publisher = new Redis(REDIS_URL);

/** Same channel convention as apps/server/src/realtime/hub.ts, so the dashboard's WebSocket
 *  hub (a separate process) picks these up and forwards them to connected browsers.
 *
 *  Envelope is always `{ type, data }` — `type` is a trusted routing string the caller passes
 *  explicitly (never derived from client-controlled input), `data` is the payload. This shape
 *  makes it structurally impossible for a caller to spread client-controlled fields into the
 *  envelope's own routing slot (see handleWebrtcClientEvent in handlers.ts for the concrete
 *  attack this closes off). */
export function publishLicenseEvent(licenseId: string, type: string, data: unknown) {
  publisher.publish(`license:${licenseId}:events`, JSON.stringify({ type, data })).catch((err) => {
    console.error("Failed to publish realtime event", err);
  });
}
