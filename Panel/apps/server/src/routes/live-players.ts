import { Router } from "express";
import Redis from "ioredis";
import { getOwnedLicense } from "../lib/license-access.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

export const livePlayersRouter = Router();

/** Same key convention as apps/ingress-api/src/handlers.ts's livePlayersKey() — kept as a
 *  literal template here rather than a shared import since the two apps don't share runtime
 *  code, only the `packages/types` wire shape. */
livePlayersRouter.get("/licenses/:id/live-players", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const raw = await redis.get(`license:${license.id}:live-players`);
  res.json(raw ? JSON.parse(raw) : []);
});
