"use client";

import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { useReplyToTicket, useTicket } from "@/lib/queries";

export default function TicketDetailPage() {
  const params = useParams<{ ticketId: string }>();
  const { data: ticket, isLoading } = useTicket(params.ticketId);
  const reply = useReplyToTicket(params.ticketId);
  const [content, setContent] = useState("");

  if (isLoading) {
    return (
      <div className="flex-1 p-4 md:p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!ticket) {
    return (
      <div className="flex-1 p-6">
        <p className="text-sm text-muted-foreground">Ticket nicht gefunden.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title={ticket.title} description={`Erstellt von ${ticket.authorName}`} actions={<TicketStatusBadge status={ticket.status} />} />
      <div className="flex-1 space-y-4 overflow-y-auto p-4 md:p-6">
        {ticket.messages.map((message) => (
          <div key={message.id} className={cn("flex gap-3", message.isStaff && "flex-row-reverse")}>
            <Avatar className="h-8 w-8 rounded-none shrink-0">
              <AvatarFallback className={cn("rounded-none", message.isStaff ? "bg-primary text-primary-foreground" : "bg-muted")}>
                {message.authorName.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className={cn("max-w-lg space-y-1", message.isStaff && "text-right")}>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{message.authorName}</span>
                {message.isStaff && <span className="text-primary">Support</span>}
                <span>{formatDate(message.createdAt)}</span>
              </div>
              <div className={cn("border px-3 py-2 text-sm", message.isStaff ? "bg-primary/10" : "bg-muted/40")}>
                {message.content}
              </div>
            </div>
          </div>
        ))}
      </div>
      {ticket.status !== "CLOSED" && (
        <div className="flex gap-2 border-t p-4 md:p-6">
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Antwort schreiben…"
            className="rounded-none"
          />
          <Button
            className="rounded-none self-end"
            disabled={!content.trim() || reply.isPending}
            onClick={() => {
              reply.mutate(content, { onSuccess: () => setContent("") });
            }}
          >
            Senden
          </Button>
        </div>
      )}
    </div>
  );
}
