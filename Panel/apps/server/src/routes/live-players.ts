import { Router } from "express";
import { z } from "zod";
import Redis from "ioredis";
import { getLicenseForPermission } from "../lib/license-access.js";
import { publishDownstreamEvent } from "../realtime/hub.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

export const livePlayersRouter = Router();

/** Same key convention as apps/ingress-api/src/handlers.ts's livePlayersKey() — kept as a
 *  literal template here rather than a shared import since the two apps don't share runtime
 *  code, only the `packages/types` wire shape. */
livePlayersRouter.get("/licenses/:id/live-players", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const raw = await redis.get(`license:${license.id}:live-players`);
  res.json(raw ? JSON.parse(raw) : []);
});

const banLivePlayerSchema = z.object({ reason: z.string().trim().min(1).max(300) });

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
  if (!Number.isInteger(serverId) || serverId < 0) return res.status(400).json({ error: "invalid_server_id" });

  const parsed = banLivePlayerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  publishDownstreamEvent(license.id, { type: "player:ban", serverId, reason: parsed.data.reason });
  res.json({ ok: true });
});
