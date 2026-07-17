"use client";

import { useParams } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { useTicketTranscript } from "@/lib/queries";

export default function TicketTranscriptDetailPage() {
  const params = useParams<{ transcriptId: string }>();
  const { data: transcript, isLoading } = useTicketTranscript(params.transcriptId);

  if (isLoading) {
    return (
      <div className="flex-1 p-4 md:p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!transcript) {
    return (
      <div className="flex-1 p-6">
        <p className="text-sm text-muted-foreground">Transcript not found.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        title={transcript.title}
        description={`Created by ${transcript.authorName} · deleted by ${transcript.deletedByName} on ${formatDate(transcript.deletedAt)}`}
        actions={<TicketStatusBadge status={transcript.status} />}
      />
      <div className="flex-1 space-y-4 overflow-y-auto p-4 md:p-6">
        {transcript.messages.map((message, index) => (
          <div key={index} className={cn("flex gap-3", message.isStaff && "flex-row-reverse")}>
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
    </div>
  );
}
