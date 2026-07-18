import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { serializeChatMessage } from "../serialize.js";
import { createRateLimiter } from "../lib/rate-limit.js";

export const chatRouter = Router();

chatRouter.get("/chat/messages", async (_req, res) => {
  const messages = await db.chatMessage.findMany({
    include: { author: true },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  res.json(messages.map(serializeChatMessage));
});

// Flood control: max 5 messages per 10s per user. Independent from the /v1 API's rate limiter
// (separate createRateLimiter() instance, see lib/rate-limit.ts) even though both key off cuids.
const checkChatFlood = createRateLimiter();
const FLOOD_LIMIT = 5;
const FLOOD_WINDOW_MS = 10_000;

// Word-boundary, case-insensitive blocklist. Deliberately shipped empty — populate with terms
// specific to this community; matching is already wired up in POST /chat/messages below.
const BLOCKED_WORDS: string[] = [];

// Generic spam shapes that don't need a wordlist: the same character hammered 10+ times in a
// row, or 3+ Discord invite links in one message (invite-spam raiding another server).
const SPAM_PATTERNS = [/(.)\1{9,}/i, /(discord\.gg\/\S+.*){3,}/i];

function violatesAutomod(content: string): boolean {
  if (SPAM_PATTERNS.some((pattern) => pattern.test(content))) return true;
  if (BLOCKED_WORDS.length === 0) return false;
  const wordPattern = new RegExp(`\\b(${BLOCKED_WORDS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  return wordPattern.test(content);
}

const sendSchema = z.object({ content: z.string().min(1).max(1000) });

chatRouter.post("/chat/messages", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.user!.id }, select: { chatMutedUntil: true } });
  if (user?.chatMutedUntil && user.chatMutedUntil > new Date()) {
    return res.status(403).json({ error: "muted", mutedUntil: user.chatMutedUntil.toISOString() });
  }

  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  if (violatesAutomod(parsed.data.content)) return res.status(400).json({ error: "blocked_content" });

  const flood = checkChatFlood(req.user!.id, FLOOD_LIMIT, FLOOD_WINDOW_MS);
  if (!flood.allowed) return res.status(429).json({ error: "rate_limited" });

  const message = await db.chatMessage.create({
    data: { authorId: req.user!.id, isStaff: req.user!.isAdmin, content: parsed.data.content },
    include: { author: true },
  });
  res.status(201).json(serializeChatMessage(message));
});

chatRouter.delete("/chat/messages/:id", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const message = await db.chatMessage.findUnique({ where: { id: req.params.id } });
  if (!message) return res.status(404).json({ error: "not_found" });

  await db.chatMessage.delete({ where: { id: message.id } });
  res.status(204).end();
});

const muteSchema = z.object({ minutes: z.number().int().min(1).max(60 * 24 * 30) });

chatRouter.post("/chat/users/:userId/mute", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const parsed = muteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await db.user.findUnique({ where: { id: req.params.userId } });
  if (!target) return res.status(404).json({ error: "not_found" });

  const chatMutedUntil = new Date(Date.now() + parsed.data.minutes * 60_000);
  await db.user.update({ where: { id: target.id }, data: { chatMutedUntil } });
  res.json({ chatMutedUntil: chatMutedUntil.toISOString() });
});

chatRouter.post("/chat/users/:userId/unmute", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const target = await db.user.findUnique({ where: { id: req.params.userId } });
  if (!target) return res.status(404).json({ error: "not_found" });

  await db.user.update({ where: { id: target.id }, data: { chatMutedUntil: null } });
  res.status(204).end();
});
