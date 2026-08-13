import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { serializeChatMessage } from "../serialize.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { enqueueGlobalDiscordLog } from "../lib/discord-webhooks.js";
import { hasActiveAccessibleLicense } from "../lib/license-access.js";
import { containsNoHtmlMarkup } from "../lib/plain-text.js";

export const chatRouter = Router({ caseSensitive: true });

chatRouter.use("/chat", async (req, res, next) => {
  if (!(await hasActiveAccessibleLicense(req.user!))) {
    return res.status(403).json({ error: "active_license_required" });
  }
  next();
});

chatRouter.get("/chat/messages", async (req, res) => {
  const messages = await db.chatMessage.findMany({
    include: { author: true },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  res.json(messages.reverse().map((message) => serializeChatMessage(message, {
    includeModerationFields: req.user!.isAdmin,
    viewerUserId: req.user!.id,
  })));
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
// row, or 3+ Discord invite links in one message (invite-spam raiding another server). The invite
// count is a plain global match, not a quantified backtracking group - the original
// /(discord\.gg\/\S+.*){3,}/i repeated a group with two adjacent greedy quantifiers over
// overlapping character classes (\S+ then .*), which is the textbook catastrophic-backtracking
// shape: benchmarked at ~186ms for a single max-length (1000 char) message with no 3rd match to
// find, entirely attacker-controlled and paid before the flood-control rate limit even runs.
const REPEATED_CHAR_PATTERN = /(.)\1{9,}/i;
const DISCORD_INVITE_PATTERN = /discord\.gg\/\S+/gi;

function violatesAutomod(content: string): boolean {
  if (REPEATED_CHAR_PATTERN.test(content)) return true;
  if ((content.match(DISCORD_INVITE_PATTERN) ?? []).length >= 3) return true;
  if (BLOCKED_WORDS.length === 0) return false;
  const wordPattern = new RegExp(`\\b(${BLOCKED_WORDS.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  return wordPattern.test(content);
}

export const chatMessageSchema = z.object({
  content: z.string().trim().min(1).max(1000).refine(containsNoHtmlMarkup, {
    message: "html_not_allowed",
  }),
}).strict();

chatRouter.post("/chat/messages", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.user!.id }, select: { chatMutedUntil: true } });
  if (user?.chatMutedUntil && user.chatMutedUntil > new Date()) {
    return res.status(403).json({ error: "muted", mutedUntil: user.chatMutedUntil.toISOString() });
  }

  const parsed = chatMessageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  // Rate-limit before running automod: the flood limiter is a cheap Map lookup, while automod
  // includes a regex scan over attacker-controlled content - checking flood first means a burst
  // of messages gets rejected before paying that cost even once.
  const flood = checkChatFlood(req.user!.id, FLOOD_LIMIT, FLOOD_WINDOW_MS);
  if (!flood.allowed) return res.status(429).json({ error: "rate_limited" });

  if (violatesAutomod(parsed.data.content)) return res.status(400).json({ error: "blocked_content" });

  const message = await db.chatMessage.create({
    data: { authorId: req.user!.id, isStaff: req.user!.isAdmin, content: parsed.data.content },
    include: { author: true },
  });
  enqueueGlobalDiscordLog("chat", {
    title: "New panel chat message",
    description: message.content,
    color: message.isStaff ? 0x3b82f6 : 0x8b5cf6,
    fields: [
      { name: "Author", value: message.author.username, inline: true },
      { name: "Author ID", value: message.authorId, inline: true },
      { name: "Staff", value: message.isStaff ? "Yes" : "No", inline: true },
      { name: "Message ID", value: message.id, inline: false },
    ],
    timestamp: message.createdAt.toISOString(),
  });
  res.status(201).json(serializeChatMessage(message, {
    includeModerationFields: req.user!.isAdmin,
    viewerUserId: req.user!.id,
  }));
});

chatRouter.delete("/chat/messages/:id", async (req, res) => {
  const message = await db.chatMessage.findUnique({
    where: { id: req.params.id },
    include: { author: true },
  });
  if (!message) return res.status(404).json({ error: "not_found" });
  if (!req.user!.isAdmin && message.authorId !== req.user!.id) {
    return res.status(403).json({ error: "forbidden" });
  }

  await db.chatMessage.delete({ where: { id: message.id } });
  enqueueGlobalDiscordLog("chat", {
    title: "Panel chat message deleted",
    description: message.content,
    color: 0x64748b,
    fields: [
      { name: "Original author", value: message.author.username, inline: true },
      { name: "Original author ID", value: message.authorId, inline: true },
      { name: "Deleted by", value: req.user!.username, inline: true },
      { name: "Message ID", value: message.id, inline: false },
    ],
    timestamp: message.createdAt.toISOString(),
  });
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
  enqueueGlobalDiscordLog("chat", {
    title: "Panel chat user muted",
    color: 0xf59e0b,
    fields: [
      { name: "User", value: target.username, inline: true },
      { name: "User ID", value: target.id, inline: true },
      { name: "Muted by", value: req.user!.username, inline: true },
      { name: "Duration", value: `${parsed.data.minutes} minutes`, inline: true },
      { name: "Muted until", value: chatMutedUntil.toISOString(), inline: false },
    ],
  });
  res.json({ chatMutedUntil: chatMutedUntil.toISOString() });
});

chatRouter.post("/chat/users/:userId/unmute", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const target = await db.user.findUnique({ where: { id: req.params.userId } });
  if (!target) return res.status(404).json({ error: "not_found" });

  await db.user.update({ where: { id: target.id }, data: { chatMutedUntil: null } });
  enqueueGlobalDiscordLog("chat", {
    title: "Panel chat user unmuted",
    color: 0x22c55e,
    fields: [
      { name: "User", value: target.username, inline: true },
      { name: "User ID", value: target.id, inline: true },
      { name: "Unmuted by", value: req.user!.username, inline: true },
    ],
  });
  res.status(204).end();
});
