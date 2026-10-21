import { Router } from "express";
import Redis from "ioredis";
import { z } from "zod";
import {
  SCREENSHOT_LEASE_PUSH_COOLDOWN_SECONDS,
  SCREENSHOT_LEASE_SECONDS,
  SCREENSHOT_MAX_AGE_MS,
  screenshotImageKey,
  screenshotIndexKey,
  screenshotLeaseCooldownKey,
  type ScreenshotStamp,
} from "@wails/types";
import { getLicenseForPermission } from "../lib/license-access.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

export const screenshotsRouter = Router({ caseSensitive: true });

const stampSchema = z.object({
  serverId: z.number().int().min(1).max(65_535),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
  at: z.number().int().positive(),
  bytes: z.number().int().min(1),
});

const imageQuerySchema = z.object({
  epoch: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  boot: z.string().regex(/^[a-f0-9]{64}$/),
  v: z.string().max(20).optional(),
}).strict();

function parseStamp(raw: string | null | undefined): ScreenshotStamp | null {
  if (!raw) return null;
  try {
    const parsed = stampSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function isFresh(stamp: ScreenshotStamp, now: number): boolean {
  return now - stamp.at <= SCREENSHOT_MAX_AGE_MS;
}

/** The latest screenshot stamp of every connection that has one. The pictures are not in here; the
 * browser fetches each one as a plain image (below). Viewing needs the same permission as the live
 * roster the pictures belong to. */
screenshotsRouter.get("/licenses/:id/screenshots", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const fields = await redis.hgetall(screenshotIndexKey(license.id));
  const now = Date.now();
  const stamps: ScreenshotStamp[] = [];
  for (const raw of Object.values(fields)) {
    const stamp = parseStamp(raw);
    if (stamp && isFresh(stamp, now)) stamps.push(stamp);
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.json(stamps);
});

/** One picture. The connection (epoch + boot id) is part of the request and must match the stored
 * stamp, so a numeric FiveM id that was reused by another player never serves the earlier player's
 * screenshot. The bytes were checked as a JPEG when they were stored. */
screenshotsRouter.get("/licenses/:id/live-players/:serverId/screenshot", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }
  const query = imageQuerySchema.safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: "invalid_query" });

  const stamp = parseStamp(await redis.hget(screenshotIndexKey(license.id), String(serverId)));
  if (
    !stamp
    || stamp.connectionEpoch !== query.data.epoch
    || stamp.resourceBootId !== query.data.boot
    || !isFresh(stamp, Date.now())
  ) {
    return res.status(404).json({ error: "not_found" });
  }

  const image = await redis.getBuffer(screenshotImageKey(license.id, stamp));
  if (!image) return res.status(404).json({ error: "not_found" });

  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Content-Length", String(image.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Each picture has its own URL (`v` is its timestamp), so it never needs revalidating; private and
  // short because it is a live view of a player, not something to keep.
  res.setHeader("Cache-Control", "private, max-age=120");
  res.send(image);
});

/** Keeps the resource taking screenshots a little longer. Every open Players page renews this; the
 * push itself is sent at most once per cooldown per license, however many browsers ask. A server that
 * is offline or too old simply never receives it, which is why this answers 200 either way. */
screenshotsRouter.post("/licenses/:id/screenshots/lease", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const cooldownKey = screenshotLeaseCooldownKey(license.id);
  const claimed = await redis.set(cooldownKey, "1", "EX", SCREENSHOT_LEASE_PUSH_COOLDOWN_SECONDS, "NX");
  if (claimed !== "OK") return res.json({ ok: true, pushed: false });

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "screenshot:lease",
      seconds: SCREENSHOT_LEASE_SECONDS,
    });
  } catch {
    await redis.del(cooldownKey).catch(() => undefined);
    return res.json({ ok: true, pushed: false });
  }
  res.json({ ok: true, pushed: true });
});
