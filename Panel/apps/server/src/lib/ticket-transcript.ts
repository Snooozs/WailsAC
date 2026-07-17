import { db } from "@wails/database";
import type { Ticket as DbTicket, TicketMessage as DbTicketMessage, User as DbUser } from "@wails/database";

type TicketWithMessages = DbTicket & {
  author: DbUser;
  messages: (DbTicketMessage & { author: DbUser })[];
};

/**
 * Snapshots a ticket into TicketTranscript and deletes it, atomically — used by both the manual
 * staff-delete endpoint (routes/tickets.ts) and the 7-day auto-cleanup job
 * (lib/ticket-cleanup.ts), so a ticket can never be removed without a transcript existing first.
 * Author names are copied as plain strings rather than kept as relations, since both the ticket's
 * author and any staff repliers may be deleted long after this transcript is written.
 */
export async function archiveAndDeleteTicket(ticket: TicketWithMessages, deletedByName: string): Promise<void> {
  await db.$transaction([
    db.ticketTranscript.create({
      data: {
        originalTicketId: ticket.id,
        title: ticket.title,
        authorName: ticket.author.username,
        status: ticket.status,
        messages: ticket.messages.map((message) => ({
          authorName: message.author.username,
          isStaff: message.isStaff,
          content: message.content,
          createdAt: message.createdAt.toISOString(),
        })),
        deletedByName,
        ticketCreatedAt: ticket.createdAt,
        ticketUpdatedAt: ticket.updatedAt,
      },
    }),
    db.ticket.delete({ where: { id: ticket.id } }),
  ]);
}
