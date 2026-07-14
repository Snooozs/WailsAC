import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { serializeTicket, serializeTicketMessage } from "../serialize.js";

export const ticketsRouter = Router();

const ticketInclude = {
  author: true,
  messages: { include: { author: true }, orderBy: { createdAt: "asc" as const } },
};

ticketsRouter.get("/tickets", async (req, res) => {
  const tickets = await db.ticket.findMany({
    where: req.user!.isAdmin ? {} : { authorId: req.user!.id },
    include: ticketInclude,
    orderBy: { updatedAt: "desc" },
  });
  res.json(tickets.map(serializeTicket));
});

ticketsRouter.get("/tickets/:id", async (req, res) => {
  const ticket = await db.ticket.findUnique({ where: { id: req.params.id }, include: ticketInclude });
  if (!ticket) return res.status(404).json({ error: "not_found" });
  if (!req.user!.isAdmin && ticket.authorId !== req.user!.id) return res.status(404).json({ error: "not_found" });
  res.json(serializeTicket(ticket));
});

const replySchema = z.object({ content: z.string().min(1).max(4000) });

ticketsRouter.post("/tickets/:id/messages", async (req, res) => {
  const ticket = await db.ticket.findUnique({ where: { id: req.params.id } });
  if (!ticket) return res.status(404).json({ error: "not_found" });
  if (!req.user!.isAdmin && ticket.authorId !== req.user!.id) return res.status(404).json({ error: "not_found" });

  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const [message] = await db.$transaction([
    db.ticketMessage.create({
      data: {
        ticketId: ticket.id,
        authorId: req.user!.id,
        isStaff: req.user!.isAdmin,
        content: parsed.data.content,
      },
      include: { author: true },
    }),
    db.ticket.update({ where: { id: ticket.id }, data: { updatedAt: new Date() } }),
  ]);

  res.status(201).json(serializeTicketMessage(message));
});
