import { randomUUID } from "node:crypto";
import { Router } from "express";
import Redis from "ioredis";
import { z } from "zod";
import { getLicenseForPermission } from "../lib/license-access.js";
import {
  matchesLivePlayerTarget,
  resolveLivePlayerTarget,
  type LivePlayerTarget,
} from "../lib/live-player-target.js";
import { generateTurnCredentials } from "../lib/turn-credentials.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";

export const webrtcRouter = Router({ caseSensitive: true });
const webrtcState = new Redis(process.env.REDIS_URL ?? "redis://localhost:56379");
const STREAM_TARGET_TTL_SECONDS = 3_600;
const streamIdSchema = z.string().uuid();
const targetIdentitySchema = z.object({
  playerId: z.number().int().min(1).max(65_535),
  playerLicense: z.string().min(1).max(256),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

function streamTargetKey(licenseId: string, streamId: string): string {
  return `webrtc:stream-target:${licenseId}:${streamId}`;
}

async function publishToActiveIngress(
  licenseId: string,
  event: Record<string, unknown>
): Promise<boolean> {
  try {
    await publishDownstreamEventRequired(licenseId, event);
    return true;
  } catch (error) {
    console.error(`Failed to dispatch WebRTC event for ${licenseId}`, error);
    return false;
  }
}

async function storeStreamTarget(
  licenseId: string,
  streamId: string,
  target: LivePlayerTarget
): Promise<void> {
  await webrtcState.set(
    streamTargetKey(licenseId, streamId),
    JSON.stringify(target),
    "EX",
    STREAM_TARGET_TTL_SECONDS
  );
}

async function loadStreamTarget(
  licenseId: string,
  streamId: string
): Promise<LivePlayerTarget | null> {
  const raw = await webrtcState.get(streamTargetKey(licenseId, streamId));
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = targetIdentitySchema.safeParse(value);
  if (!parsed.success) return null;
  const current = await resolveLivePlayerTarget(licenseId, parsed.data.playerId);
  if (!current || !matchesLivePlayerTarget(current, parsed.data)) {
    await webrtcState.del(streamTargetKey(licenseId, streamId));
    return null;
  }
  // Refresh only a valid claim for the same live connection. It remains bounded and naturally
  // disappears after abandoned negotiations or a dashboard crash.
  await webrtcState.expire(
    streamTargetKey(licenseId, streamId),
    STREAM_TARGET_TTL_SECONDS
  );
  return current;
}

async function resolveExpectedTarget(
  licenseId: string,
  expected: z.infer<typeof targetIdentitySchema>
): Promise<LivePlayerTarget | null> {
  const current = await resolveLivePlayerTarget(licenseId, expected.playerId);
  return current && matchesLivePlayerTarget(current, expected) ? current : null;
}

/**
 * Multistream signaling: the browser negotiates a WebRTC connection with the specific FiveM
 * client (identified by its FXServer player id), pushed down via publishDownstreamEvent ->
 * Redis `license:{id}:downstream` -> apps/ingress-api forwards to that license's open FiveM
 * WebSocket (see apps/ingress-api/src/ws.ts). This is the reverse direction of the normal
 * FiveM -> ingress-api -> browser event flow. Live spectating exposes the same player state as
 * the Players page, so every endpoint uses PLAYERS_LOOKUP until a dedicated stream permission
 * exists.
 */

const requestStreamSchema = targetIdentitySchema;

webrtcRouter.post("/licenses/:id/webrtc/request-stream", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = requestStreamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await resolveExpectedTarget(license.id, parsed.data);
  if (!target) return res.status(409).json({ error: "stale_player_target" });

  const turnCredentials = generateTurnCredentials();
  if (!turnCredentials) return res.status(503).json({ error: "turn_not_configured" });

  const streamId = randomUUID();
  const { iceServers } = turnCredentials;
  await storeStreamTarget(license.id, streamId, target);

  const published = await publishToActiveIngress(license.id, {
    type: "webrtc:start_stream_request",
    ...target,
    streamId,
    iceServers,
  });
  if (!published) {
    await webrtcState.del(streamTargetKey(license.id, streamId)).catch(() => {});
    return res.status(503).json({ error: "downstream_unavailable" });
  }

  res.json({ streamId, iceServers });
});

const heartbeatProbeClaimSchema = z.object({
  ...targetIdentitySchema.shape,
  probeId: z.string().min(12).max(128),
}).strict();

/**
 * Claims one FXServer-issued heartbeat-recovery probe and starts its stream. The ingress event is
 * broadcast to every authorized dashboard tab, so Redis SET NX is essential here: exactly one
 * browser may become the WebRTC peer, rather than every open tab multiplying capture load.
 *
 * A missing/closed dashboard has no claimant. That intentionally produces no stream and the
 * FXServer falls back to a kick-only heartbeat timeout; this endpoint never decides bans.
 */
webrtcRouter.post("/licenses/:id/webrtc/claim-heartbeat-liveness-probe", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = heartbeatProbeClaimSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const { probeId, ...expectedTarget } = parsed.data;
  const target = await resolveExpectedTarget(license.id, expectedTarget);
  if (!target) return res.status(409).json({ error: "stale_player_target" });

  const turnCredentials = generateTurnCredentials();
  if (!turnCredentials) return res.status(503).json({ error: "turn_not_configured" });

  const probeClaimKey = `webrtc:heartbeat-liveness-probe:${license.id}:${probeId}`;
  const claimed = await webrtcState.set(
    probeClaimKey,
    "claimed",
    "EX",
    20,
    "NX"
  );
  if (claimed !== "OK") return res.status(409).json({ error: "already_claimed" });

  const streamId = randomUUID();
  const { iceServers } = turnCredentials;
  await storeStreamTarget(license.id, streamId, target);
  const published = await publishToActiveIngress(license.id, {
    type: "webrtc:start_stream_request",
    ...target,
    streamId,
    probeId,
    iceServers,
  });
  if (!published) {
    await Promise.allSettled([
      webrtcState.del(streamTargetKey(license.id, streamId)),
      webrtcState.del(probeClaimKey),
    ]);
    return res.status(503).json({ error: "downstream_unavailable" });
  }

  res.json({ streamId, iceServers });
});

const offerSchema = z.object({
  streamId: streamIdSchema,
  offer: z.object({
    type: z.literal("offer"),
    sdp: z.string().min(1).max(96 * 1024),
  }).strict(),
}).strict();

webrtcRouter.post("/licenses/:id/webrtc/offer", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = offerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await loadStreamTarget(license.id, parsed.data.streamId);
  if (!target) return res.status(409).json({ error: "stale_stream_target" });

  if (!(await publishToActiveIngress(license.id, {
    type: "webrtc:offer",
    ...target,
    ...parsed.data,
  }))) {
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});

const iceCandidateSchema = z.object({
  streamId: streamIdSchema,
  candidate: z.object({
    candidate: z.string().min(1).max(16_384),
    sdpMLineIndex: z.number().int().min(0).max(65_535).nullable().optional(),
    sdpMid: z.string().max(256).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }).strict(),
}).strict();

webrtcRouter.post("/licenses/:id/webrtc/ice-candidate", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = iceCandidateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await loadStreamTarget(license.id, parsed.data.streamId);
  if (!target) return res.status(409).json({ error: "stale_stream_target" });

  if (!(await publishToActiveIngress(license.id, {
    type: "webrtc:ice_candidate_remote",
    ...target,
    ...parsed.data,
  }))) {
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});

const stopStreamSchema = z.object({ streamId: streamIdSchema }).strict();

webrtcRouter.post("/licenses/:id/webrtc/stop-stream", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = stopStreamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await loadStreamTarget(license.id, parsed.data.streamId);
  if (!target) return res.status(409).json({ error: "stale_stream_target" });

  if (!(await publishToActiveIngress(license.id, {
    type: "webrtc:stop_stream",
    ...target,
    ...parsed.data,
  }))) {
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  await webrtcState.del(streamTargetKey(license.id, parsed.data.streamId));
  res.json({ ok: true });
});
