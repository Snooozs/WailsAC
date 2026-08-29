import { Router } from "express";
import { z } from "zod";
import Redis from "ioredis";
import { getLicenseForPermission } from "../lib/license-access.js";
import {
  matchesLivePlayerTarget,
  resolveLivePlayerTarget,
} from "../lib/live-player-target.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

export const livePlayersRouter = Router({ caseSensitive: true });

/** Same key convention as apps/ingress-api/src/handlers.ts's livePlayersKey() — kept as a
 *  literal template here rather than a shared import since the two apps don't share runtime
 *  code, only the `packages/types` wire shape. */
livePlayersRouter.get("/licenses/:id/live-players", async (req, res) => {
  const license = await getLicenseForPermission(
    req.params.id,
    req.user!,
    "PLAYERS_LOOKUP"
  );
  if (!license) return res.status(404).json({ error: "not_found" });

  const raw = await redis.get(`license:${license.id}:live-players`);
  res.json(raw ? JSON.parse(raw) : []);
});

const banLivePlayerSchema = z.object({
  reason: z.string().trim().min(1).max(300),
  playerLicense: z.string().min(1).max(256),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const kickLivePlayerSchema = banLivePlayerSchema.omit({ reason: true });

/**
 * Bans a currently-connected player straight off the live list — same downstream channel
 * remote console uses (license:{id}:downstream -> apps/ingress-api -> the license's open
 * FiveM WebSocket). The FXServer-side anticheat already handles `wails:push:player:ban`
 * ({ type: "player:ban", serverId, reason }): records the ban in the Panel, drops the
 * player, and blocks rejoin. `serverId` is the FXServer server-side player id (from
 * LivePlayerState.id), not a Player/Ban record id — it only identifies who to drop right now.
 */
livePlayersRouter.post("/licenses/:id/live-players/:serverId/ban", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = banLivePlayerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "player:ban",
      serverId: target.playerId,
      playerLicense: target.playerLicense,
      connectionEpoch: target.connectionEpoch,
      resourceBootId: target.resourceBootId,
      reason: parsed.data.reason,
    });
  } catch (error) {
    console.error(`Failed to dispatch live ban for ${license.id}/${target.playerId}`, error);
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});

/** Kicks the exact live connection selected in the Panel without creating a ban. The complete
 * connection identity is revalidated immediately before publishing so an old browser card cannot
 * hit a different player after FXServer reuses the numeric server id. */
livePlayersRouter.post("/licenses/:id/live-players/:serverId/kick", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = kickLivePlayerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "player:kick",
      serverId: target.playerId,
      playerLicense: target.playerLicense,
      connectionEpoch: target.connectionEpoch,
      resourceBootId: target.resourceBootId,
    });
  } catch (error) {
    console.error(`Failed to dispatch live kick for ${license.id}/${target.playerId}`, error);
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});
