import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";

export const legacyAuthRouter = Router();

const bodySchema = z.object({
  key: z.string().trim().regex(/^WAILS-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/i),
});

type AttemptBucket = { count: number; resetAt: number };
const attempts = new Map<string, AttemptBucket>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function allowAttempt(ip: string): boolean {
  const now = Date.now();
  const bucket = attempts.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (bucket.count >= MAX_ATTEMPTS) return false;
  bucket.count += 1;
  return true;
}

legacyAuthRouter.post("/resolve", async (req, res) => {
  if (!allowAttempt(req.ip ?? req.socket.remoteAddress ?? "unknown")) {
    return res.status(429).json({ error: "too_many_attempts" });
  }

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(401).json({ error: "invalid_credentials" });

  const lookupHash = createHash("sha256").update(parsed.data.key.toUpperCase()).digest("hex");
  const user = await db.user.findUnique({
    where: { legacyKeyLookupHash: lookupHash },
    select: { email: true },
  });

  if (!user) return res.status(401).json({ error: "invalid_credentials" });
  return res.json({ email: user.email });
});
