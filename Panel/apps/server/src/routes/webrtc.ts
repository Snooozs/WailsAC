import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getLicenseForPermission } from "../lib/license-access.js";
import { generateTurnCredentials } from "../lib/turn-credentials.js";
import { publishDownstreamEvent } from "../realtime/hub.js";

export const webrtcRouter = Router();

/**
 * Multistream signaling: the browser negotiates a WebRTC connection with the specific FiveM
 * client (identified by its FXServer player id), pushed down via publishDownstreamEvent ->
 * Redis `license:{id}:downstream` -> apps/ingress-api forwards to that license's open FiveM
 * WebSocket (see apps/ingress-api/src/ws.ts). This is the reverse direction of the normal
 * FiveM -> ingress-api -> browser event flow. Gated to "ANY" permission (owner, or a member who
 * holds at least one explicitly granted permission) - same bar the pre-rewrite project used for
 * its multistream page, since live-spectating a player is sensitive enough that a member with
 * zero granted permissions shouldn't reach it either.
 */

const requestStreamSchema = z.object({ playerId: z.number().int() });

webrtcRouter.post("/licenses/:id/webrtc/request-stream", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "ANY");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = requestStreamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const streamId = randomUUID();
  const { iceServers } = generateTurnCredentials();

  publishDownstreamEvent(license.id, {
    type: "webrtc:start_stream_request",
    playerId: parsed.data.playerId,
    streamId,
    iceServers,
  });

  res.json({ streamId, iceServers });
});

const offerSchema = z.object({
  playerId: z.number().int(),
  streamId: z.string().min(1),
  offer: z.object({ type: z.literal("offer"), sdp: z.string() }),
});

webrtcRouter.post("/licenses/:id/webrtc/offer", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "ANY");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = offerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  publishDownstreamEvent(license.id, { type: "webrtc:offer", ...parsed.data });
  res.json({ ok: true });
});

const iceCandidateSchema = z.object({
  playerId: z.number().int(),
  streamId: z.string().min(1),
  candidate: z.object({
    candidate: z.string(),
    sdpMLineIndex: z.number().nullable().optional(),
    sdpMid: z.string().nullable().optional(),
  }),
});

webrtcRouter.post("/licenses/:id/webrtc/ice-candidate", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "ANY");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = iceCandidateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  publishDownstreamEvent(license.id, { type: "webrtc:ice_candidate_remote", ...parsed.data });
  res.json({ ok: true });
});

const stopStreamSchema = z.object({ playerId: z.number().int(), streamId: z.string().min(1) });

webrtcRouter.post("/licenses/:id/webrtc/stop-stream", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "ANY");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = stopStreamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  publishDownstreamEvent(license.id, { type: "webrtc:stop_stream", ...parsed.data });
  res.json({ ok: true });
});
