"use client";

import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { useTicketTranscripts } from "@/lib/queries";

export default function TicketTranscriptsPage() {
  const { data: transcripts, isLoading } = useTicketTranscripts();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Ticket Transcripts" description="Snapshots of every deleted ticket, taken right before deletion" />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-2">
          {transcripts?.map((transcript) => (
            <Link key={transcript.id} href={`/dashboard/admin/ticket-transcripts/${transcript.id}`}>
              <Card className="transition-colors hover:bg-muted/40">
                <CardContent className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{transcript.title}</p>
                    <p className="text-xs text-muted-foreground">
                      by {transcript.authorName} · deleted by {transcript.deletedByName} · {formatRelative(transcript.deletedAt)}
                    </p>
                  </div>
                  <TicketStatusBadge status={transcript.status} />
                </CardContent>
              </Card>
            </Link>
          ))}
          {!transcripts?.length && <p className="text-sm text-muted-foreground">No deleted tickets yet.</p>}
        </div>
      )}
    </div>
  );
}
