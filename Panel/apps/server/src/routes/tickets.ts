import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { serializeTicket, serializeTicketMessage, serializeTicketTranscript } from "../serialize.js";
import { archiveAndDeleteTicket } from "../lib/ticket-transcript.js";
import { enqueueGlobalDiscordLog, ticketPanelUrl } from "../lib/discord-webhooks.js";
import { containsNoHtmlMarkup } from "../lib/plain-text.js";

export const ticketsRouter = Router({ caseSensitive: true });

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

// Staff-only, on top of the automatic 7-day-after-close cleanup (lib/ticket-cleanup.ts) — lets
// staff remove a ticket immediately (spam, duplicate, resolved-and-not-worth-waiting-a-week-for).
// Every deletion path goes through archiveAndDeleteTicket, so a transcript always exists first.
ticketsRouter.delete("/tickets/:id", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const ticket = await db.ticket.findUnique({ where: { id: req.params.id }, include: ticketInclude });
  if (!ticket) return res.status(404).json({ error: "not_found" });

  await archiveAndDeleteTicket(ticket, req.user!.username);
  enqueueGlobalDiscordLog("tickets", {
    title: "Ticket deleted",
    color: 0x64748b,
    fields: [
      { name: "Ticket", value: ticket.title, inline: false },
      { name: "Ticket ID", value: ticket.id, inline: false },
      { name: "Author", value: ticket.author.username, inline: true },
      { name: "Deleted by", value: req.user!.username, inline: true },
      { name: "Status", value: ticket.status, inline: true },
      { name: "Messages", value: String(ticket.messages.length), inline: true },
    ],
  });
  res.status(204).end();
});

ticketsRouter.get("/ticket-transcripts", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const transcripts = await db.ticketTranscript.findMany({ orderBy: { deletedAt: "desc" } });
  res.json(transcripts.map(serializeTicketTranscript));
});

ticketsRouter.get("/ticket-transcripts/:id", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const transcript = await db.ticketTranscript.findUnique({ where: { id: req.params.id } });
  if (!transcript) return res.status(404).json({ error: "not_found" });
  res.json(serializeTicketTranscript(transcript));
});

export const createTicketSchema = z.object({
  title: z.string().trim().min(3).max(120).refine(containsNoHtmlMarkup, {
    message: "html_not_allowed",
  }),
  content: z.string().trim().min(1).max(4000).refine(containsNoHtmlMarkup, {
    message: "html_not_allowed",
  }),
}).strict();

ticketsRouter.post("/tickets", async (req, res) => {
  const parsed = createTicketSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const ticket = await db.ticket.create({
    data: {
      title: parsed.data.title,
      authorId: req.user!.id,
      messages: {
        create: {
          authorId: req.user!.id,
          isStaff: req.user!.isAdmin,
          content: parsed.data.content,
        },
      },
    },
    include: ticketInclude,
  });
  enqueueGlobalDiscordLog("tickets", {
    title: "Ticket opened",
    description: parsed.data.content,
    color: 0xf59e0b,
    fields: [
      { name: "Title", value: ticket.title, inline: false },
      { name: "Ticket ID", value: ticket.id, inline: false },
      { name: "Author", value: req.user!.username, inline: true },
      { name: "Author ID", value: req.user!.id, inline: true },
      { name: "Staff", value: req.user!.isAdmin ? "Yes" : "No", inline: true },
      { name: "Panel", value: ticketPanelUrl(ticket.id), inline: false },
    ],
    timestamp: ticket.createdAt.toISOString(),
  });
  res.status(201).json(serializeTicket(ticket));
});

export const ticketReplySchema = z.object({
  content: z.string().trim().min(1).max(4000).refine(containsNoHtmlMarkup, {
    message: "html_not_allowed",
  }),
}).strict();

ticketsRouter.post("/tickets/:id/messages", async (req, res) => {
  const ticket = await db.ticket.findUnique({ where: { id: req.params.id } });
  if (!ticket) return res.status(404).json({ error: "not_found" });
  if (!req.user!.isAdmin && ticket.authorId !== req.user!.id) return res.status(404).json({ error: "not_found" });

  const parsed = ticketReplySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  // A staff reply on a fresh ticket counts as picking it up — matches common support-tool
  // convention and gives OPEN tickets a signal besides "nobody ever changed this."  Doesn't touch
  // IN_PROGRESS/CLOSED so a staff reply never silently reopens or re-flags an already-handled
  // ticket; status is still Ticket.status's job elsewhere (PATCH below).
  const statusUpdate = req.user!.isAdmin && ticket.status === "OPEN" ? { status: "IN_PROGRESS" as const } : {};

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
    db.ticket.update({ where: { id: ticket.id }, data: { updatedAt: new Date(), ...statusUpdate } }),
  ]);

  enqueueGlobalDiscordLog("tickets", {
    title: "New ticket message",
    description: parsed.data.content,
    color: req.user!.isAdmin ? 0x3b82f6 : 0xf59e0b,
    fields: [
      { name: "Ticket ID", value: ticket.id, inline: false },
      { name: "Author", value: req.user!.username, inline: true },
      { name: "Author ID", value: req.user!.id, inline: true },
      { name: "Staff", value: req.user!.isAdmin ? "Yes" : "No", inline: true },
      { name: "Panel", value: ticketPanelUrl(ticket.id), inline: false },
    ],
    timestamp: message.createdAt.toISOString(),
  });
  res.status(201).json(serializeTicketMessage(message));
});

const updateStatusSchema = z.object({ status: z.enum(["OPEN", "IN_PROGRESS", "CLOSED"]) });

/**
 * Staff-only: the only place Ticket.status ever changes explicitly (see also the reply handler's
 * OPEN -> IN_PROGRESS auto-bump above). Previously nothing in the whole system ever wrote this
 * field past its OPEN default — every ticket stayed "open" forever regardless of what staff did.
 */
ticketsRouter.patch("/tickets/:id/status", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });

  const parsed = updateStatusSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const ticket = await db.ticket.findUnique({ where: { id: req.params.id } });
  if (!ticket) return res.status(404).json({ error: "not_found" });

  const updated = await db.ticket.update({
    where: { id: ticket.id },
    data: { status: parsed.data.status, updatedAt: new Date() },
    include: ticketInclude,
  });
  enqueueGlobalDiscordLog("tickets", {
    title: "Ticket status changed",
    color: parsed.data.status === "CLOSED" ? 0x22c55e : 0x3b82f6,
    fields: [
      { name: "Ticket", value: ticket.title, inline: false },
      { name: "Ticket ID", value: ticket.id, inline: false },
      { name: "Changed by", value: req.user!.username, inline: true },
      { name: "Previous status", value: ticket.status, inline: true },
      { name: "New status", value: parsed.data.status, inline: true },
      { name: "Panel", value: ticketPanelUrl(ticket.id), inline: false },
    ],
  });
  res.json(serializeTicket(updated));
});
