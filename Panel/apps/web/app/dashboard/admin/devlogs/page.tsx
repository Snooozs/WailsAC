"use client";

import { ChevronDown } from "lucide-react";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { useDevLogs } from "@/lib/queries";
import type { DevLogBatch } from "@/lib/api/client";

// Distinct from SeverityBadge (components/status-badge.tsx), which styles ServerLog's
// info/warning/detection/critical enum — this is log/logOk/logWarn/logDev's own severity set.
const DEVLOG_SEVERITY_STYLES: Record<string, string> = {
  info: "border-sky-500/40 text-sky-500",
  ok: "border-emerald-500/40 text-emerald-500",
  warn: "border-amber-500/40 text-amber-500",
  dev: "border-muted-foreground/30 text-muted-foreground",
};

function DevLogSeverityBadge({ severity }: { severity: string }) {
  return (
    <Badge variant="outline" className={cn("rounded-none capitalize", DEVLOG_SEVERITY_STYLES[severity])}>
      {severity}
    </Badge>
  );
}

function BatchRow({ batch }: { batch: DevLogBatch }) {
  const [open, setOpen] = useState(false);
  const counts = Object.entries(batch.severityCounts);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border">
      <CollapsibleTrigger
        render={<button type="button" />}
        className="flex w-full items-center justify-between gap-3 p-3 text-left hover:bg-accent/50"
      >
        <div className="flex flex-1 items-center gap-3 overflow-hidden">
          <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{batch.serverName ?? "Unknown server"}</p>
            <p className="text-xs text-muted-foreground">
              {formatDate(batch.createdAt)} · {batch.entryCount} entries
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {counts.map(([severity, count]) => (
            <DevLogSeverityBadge key={severity} severity={`${severity} (${count})`} />
          ))}
        </div>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-1 border-t bg-muted/20 p-3 font-mono text-xs">
          {batch.decryptError ? (
            <p className="text-red-500">Failed to decrypt: {batch.decryptError}</p>
          ) : batch.entries.length === 0 ? (
            <p className="text-muted-foreground">No entries.</p>
          ) : (
            batch.entries.map((entry, i) => (
              <div key={i} className="flex gap-2">
                <span className="shrink-0">
                  <DevLogSeverityBadge severity={entry.severity} />
                </span>
                <span className="whitespace-pre-wrap break-all text-foreground/90">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export default function AdminDevLogsPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading } = useDevLogs({ page });

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Devlogs"
        description="Staff-only diagnostic logs from every server's log/logOk/logWarn/logDev calls — encrypted at rest, decrypted only here. Never visible to license owners."
      />
      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="space-y-2">
          {data?.batches.map((batch) => (
            <BatchRow key={batch.id} batch={batch} />
          ))}
          {data?.batches.length === 0 && <p className="p-4 text-center text-muted-foreground">No devlog batches yet.</p>}
        </div>
      )}
      {data && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between">
          <Button
            variant="outline"
            className="rounded-none"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {page} of {data.pagination.totalPages}
          </span>
          <Button
            variant="outline"
            className="rounded-none"
            disabled={page >= data.pagination.totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
