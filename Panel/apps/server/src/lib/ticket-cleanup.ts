import { db } from "@wails/database";
import { archiveAndDeleteTicket } from "./ticket-transcript.js";

const CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly is plenty for a 7-day threshold
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DELETED_BY_SYSTEM = "system (auto-cleanup)";

/**
 * A closed ticket's `updatedAt` never changes again while it stays closed — reopening it (the
 * only way to reply again, see the ticket detail page) moves it out of CLOSED and therefore out
 * of this query too — so `updatedAt` is a safe proxy for "closed since" without a dedicated
 * closedAt column. Each match is archived into TicketTranscript before deletion, same as a
 * manual staff delete (lib/ticket-transcript.ts) — nothing here ever deletes a ticket directly.
 */
async function deleteOldClosedTickets(): Promise<void> {
  const cutoff = new Date(Date.now() - RETENTION_MS);
  const tickets = await db.ticket.findMany({
    where: { status: "CLOSED", updatedAt: { lt: cutoff } },
    include: { author: true, messages: { include: { author: true }, orderBy: { createdAt: "asc" } } },
  });

  for (const ticket of tickets) {
    await archiveAndDeleteTicket(ticket, DELETED_BY_SYSTEM);
  }
  if (tickets.length > 0) console.log(`[tickets] auto-deleted ${tickets.length} ticket(s) closed for over 7 days`);
}

export function startTicketCleanupJob(): void {
  const run = () => {
    deleteOldClosedTickets().catch((err) => console.error("[tickets] cleanup failed:", err));
  };
  run();
  setInterval(run, CHECK_INTERVAL_MS);
}
