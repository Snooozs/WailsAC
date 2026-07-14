import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { serializeChatMessage } from "../serialize.js";

export const chatRouter = Router();

chatRouter.get("/chat/messages", async (_req, res) => {
  const messages = await db.chatMessage.findMany({
    include: { author: true },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  res.json(messages.map(serializeChatMessage));
});

const sendSchema = z.object({ content: z.string().min(1).max(1000) });

chatRouter.post("/chat/messages", async (req, res) => {
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const message = await db.chatMessage.create({
    data: { authorId: req.user!.id, isStaff: req.user!.isAdmin, content: parsed.data.content },
    include: { author: true },
  });
  res.status(201).json(serializeChatMessage(message));
});
