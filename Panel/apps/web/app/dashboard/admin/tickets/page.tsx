"use client";

import Link from "next/link";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { formatRelative } from "@/lib/format";
import { useTickets } from "@/lib/queries";

export default function AdminTicketsPage() {
  const { data: tickets, isLoading } = useTickets();
  const [compact, setCompact] = useState(false);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Tickets (Staff View)" description="All customer support requests" actions={<label className="flex items-center gap-2 text-sm text-muted-foreground">Compact <Switch checked={compact} onCheckedChange={setCompact} /></label>} />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-2">
          {tickets?.map((ticket) => (
            <Link key={ticket.id} href={`/dashboard/tickets/${ticket.id}`}>
              <Card className="transition-colors hover:bg-muted/40">
                <CardContent className={`flex items-center justify-between gap-4 ${compact ? "py-1.5" : "py-3"}`}>
                  <div className="min-w-0">
                    <p className="truncate font-medium">{ticket.title}</p>
                    <p className="text-xs text-muted-foreground">
                      by {ticket.authorName} · last updated {formatRelative(ticket.updatedAt)}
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
