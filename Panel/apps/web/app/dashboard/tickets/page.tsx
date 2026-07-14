"use client";

import { Plus } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { useTickets } from "@/lib/queries";

export default function TicketsPage() {
  const { data: tickets, isLoading } = useTickets();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Support-Tickets"
        description="Fragen und Probleme mit dem Wails-Support klären"
        actions={
          <Button className="rounded-none">
            <Plus className="size-4" /> Neues Ticket
          </Button>
        }
      />

      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-2">
          {tickets?.map((ticket) => (
            <Link key={ticket.id} href={`/dashboard/tickets/${ticket.id}`}>
              <Card className="transition-colors hover:bg-muted/40">
                <CardContent className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{ticket.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {ticket.messages.length} Nachrichten · zuletzt aktualisiert {formatRelative(ticket.updatedAt)}
                    </p>
                  </div>
                  <TicketStatusBadge status={ticket.status} />
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
