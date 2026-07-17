import { db } from "@wails/database";

const CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly is plenty for a 7-day threshold
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A closed ticket's `updatedAt` never changes again while it stays closed — reopening it (the
 * only way to reply again, see the ticket detail page) moves it out of CLOSED and therefore out
 * of this query too — so `updatedAt` is a safe proxy for "closed since" without a dedicated
 * closedAt column. TicketMessage cascades on Ticket delete (schema.prisma), so this alone is
 * enough to clean up.
 */
async function deleteOldClosedTickets(): Promise<void> {
  const cutoff = new Date(Date.now() - RETENTION_MS);
  const { count } = await db.ticket.deleteMany({
    where: { status: "CLOSED", updatedAt: { lt: cutoff } },
  });
  if (count > 0) console.log(`[tickets] auto-deleted ${count} ticket(s) closed for over 7 days`);
}

export function startTicketCleanupJob(): void {
  const run = () => {
    deleteOldClosedTickets().catch((err) => console.error("[tickets] cleanup failed:", err));
  };
  run();
  setInterval(run, CHECK_INTERVAL_MS);
}
