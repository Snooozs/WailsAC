import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getLicenseForPermission } from "../lib/license-access.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { generateTurnCredentials } from "../lib/turn-credentials.js";
import {
  authorizeWebrtcStream,
  hasWebrtcStreamAuthorization,
  revokeWebrtcStream,
} from "../lib/webrtc-streams.js";
import { publishDownstreamEvent } from "../realtime/hub.js";

export const webrtcRouter = Router();
const checkWebrtcFlood = createRateLimiter();

function isWebrtcRequestAllowed(userId: string, licenseId: string, action: "start" | "signal"): boolean {
  const limit = action === "start" ? 10 : 120;
  const windowMs = action === "start" ? 60_000 : 10_000;
  return checkWebrtcFlood(`${userId}:${licenseId}:${action}`, limit, windowMs).allowed;
}

/**
 * Multistream signaling: the browser negotiates a WebRTC connection with the specific FiveM
 * client (identified by its FXServer player id), pushed down via publishDownstreamEvent ->
 * Redis `license:{id}:downstream` -> apps/ingress-api forwards to that license's open FiveM
 * WebSocket (see apps/ingress-api/src/ws.ts). This is the reverse direction of the normal
 * FiveM -> ingress-api -> browser event flow. Live spectating exposes player state and therefore
 * requires the same PLAYERS_LOOKUP permission as the player pages.
 */

const playerIdSchema = z.number().int().min(1).max(65535);
const streamIdSchema = z.string().uuid();
const requestStreamSchema = z.object({ playerId: playerIdSchema }).strict();

webrtcRouter.post("/licenses/:id/webrtc/request-stream", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = requestStreamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  if (!isWebrtcRequestAllowed(req.user!.id, license.id, "start")) {
    return res.status(429).json({ error: "rate_limited" });
  }

  let streamId: string | null = null;
  for (let attempt = 0; attempt < 3 && !streamId; attempt += 1) {
    const candidate = randomUUID();
    if (await authorizeWebrtcStream(license.id, candidate, parsed.data.playerId, req.user!.id)) streamId = candidate;
  }
  if (!streamId) return res.status(503).json({ error: "stream_authorization_unavailable" });
  const { iceServers } = generateTurnCredentials();

  const subscribers = await publishDownstreamEvent(license.id, {
    type: "webrtc:start_stream_request",
    playerId: parsed.data.playerId,
    streamId,
    iceServers,
  });
  if (subscribers < 1) {
    await revokeWebrtcStream(license.id, streamId, parsed.data.playerId, req.user!.id);
    return res.status(503).json({ error: "server_unavailable" });
  }

  res.json({ streamId, iceServers });
});

const offerSchema = z.object({
  playerId: playerIdSchema,
  streamId: streamIdSchema,
  offer: z.object({ type: z.literal("offer"), sdp: z.string().min(1).max(60000) }).strict(),
}).strict();

webrtcRouter.post("/licenses/:id/webrtc/offer", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = offerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  if (!isWebrtcRequestAllowed(req.user!.id, license.id, "signal")) {
    return res.status(429).json({ error: "rate_limited" });
  }
  if (
    !(await hasWebrtcStreamAuthorization(
      license.id,
      parsed.data.streamId,
      parsed.data.playerId,
      req.user!.id,
    ))
  ) {
    return res.status(404).json({ error: "stream_not_found" });
  }

  if ((await publishDownstreamEvent(license.id, { type: "webrtc:offer", ...parsed.data })) < 1) {
    return res.status(503).json({ error: "server_unavailable" });
  }
  res.json({ ok: true });
});

const iceCandidateSchema = z.object({
  playerId: playerIdSchema,
  streamId: streamIdSchema,
  candidate: z.object({
    candidate: z.string().max(8192),
    sdpMLineIndex: z.number().int().min(0).max(65535).nullable().optional(),
    sdpMid: z.string().max(256).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }).strict(),
}).strict();

webrtcRouter.post("/licenses/:id/webrtc/ice-candidate", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = iceCandidateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  if (!isWebrtcRequestAllowed(req.user!.id, license.id, "signal")) {
    return res.status(429).json({ error: "rate_limited" });
  }
  if (
    !(await hasWebrtcStreamAuthorization(
      license.id,
      parsed.data.streamId,
      parsed.data.playerId,
      req.user!.id,
    ))
  ) {
    return res.status(404).json({ error: "stream_not_found" });
  }

  if ((await publishDownstreamEvent(license.id, { type: "webrtc:ice_candidate_remote", ...parsed.data })) < 1) {
    return res.status(503).json({ error: "server_unavailable" });
  }
  res.json({ ok: true });
});

const stopStreamSchema = z.object({ playerId: playerIdSchema, streamId: streamIdSchema }).strict();

webrtcRouter.post("/licenses/:id/webrtc/stop-stream", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = stopStreamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  if (
    !(await hasWebrtcStreamAuthorization(
      license.id,
      parsed.data.streamId,
      parsed.data.playerId,
      req.user!.id,
    ))
  ) {
    return res.status(404).json({ error: "stream_not_found" });
  }

  if ((await publishDownstreamEvent(license.id, { type: "webrtc:stop_stream", ...parsed.data })) < 1) {
    return res.status(503).json({ error: "server_unavailable" });
  }
  await revokeWebrtcStream(license.id, parsed.data.streamId, parsed.data.playerId, req.user!.id);
  res.json({ ok: true });
});
