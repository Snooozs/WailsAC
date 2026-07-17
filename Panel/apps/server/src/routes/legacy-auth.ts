import { Router } from "express";
import { z } from "zod";
import { db, Prisma } from "@wails/database";
import {
  deriveAccountKeyIdentity,
  generateAccountKey,
  hashPassword,
} from "@wails/crypto";

export const legacyAuthRouter = Router();

const bodySchema = z.object({
  key: z.string().trim().regex(/^WAILS-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/i),
});

type AttemptBucket = { count: number; resetAt: number };
const attempts = new Map<string, AttemptBucket>();
const registrations = new Map<string, AttemptBucket>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const REGISTRATION_WINDOW_MS = 60 * 60 * 1000;
const MAX_REGISTRATIONS = 5;

function allowAttempt(
  buckets: Map<string, AttemptBucket>,
  ip: string,
  windowMs: number,
  maxAttempts: number,
): boolean {
  const now = Date.now();
  const bucket = buckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxAttempts) return false;
  bucket.count += 1;
  return true;
}

legacyAuthRouter.post("/resolve", async (req, res) => {
  if (!allowAttempt(
    attempts,
    req.ip ?? req.socket.remoteAddress ?? "unknown",
    WINDOW_MS,
    MAX_ATTEMPTS,
  )) {
    return res.status(429).json({ error: "too_many_attempts" });
  }

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(401).json({ error: "invalid_credentials" });

  const { lookupHash } = deriveAccountKeyIdentity(parsed.data.key);
  const user = await db.user.findUnique({
    where: { legacyKeyLookupHash: lookupHash },
    select: { email: true },
  });

  if (!user) return res.status(401).json({ error: "invalid_credentials" });
  res.set("Cache-Control", "no-store");
  return res.json({ email: user.email });
});

legacyAuthRouter.post("/register", async (req, res, next) => {
  if (!allowAttempt(
    registrations,
    req.ip ?? req.socket.remoteAddress ?? "unknown",
    REGISTRATION_WINDOW_MS,
    MAX_REGISTRATIONS,
  )) {
    return res.status(429).json({ error: "too_many_registrations" });
  }

  res.set("Cache-Control", "no-store");

  for (let collisionAttempt = 0; collisionAttempt < 5; collisionAttempt += 1) {
    const key = generateAccountKey();
    const identity = deriveAccountKeyIdentity(key);
    const password = await hashPassword(identity.normalizedKey);

    try {
      await db.user.create({
        data: {
          username: identity.username,
          name: identity.username,
          email: identity.email,
          emailVerified: true,
          legacyKeyLookupHash: identity.lookupHash,
          accounts: {
            create: {
              accountId: identity.email,
              providerId: "credential",
              password,
            },
          },
        },
      });
      return res.status(201).json({ key: identity.normalizedKey });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        continue;
      }
      return next(error);
    }
  }

  return res.status(503).json({ error: "key_generation_failed" });
});
