"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useServerDevLogs } from "@/lib/queries";

export default function ServerDevLogsPage() {
  const { serverId } = useParams<{ serverId: string }>();
  const [scope, setScope] = useState<"SERVER" | "PLAYER">("SERVER");
  const { data, isLoading, isError } = useServerDevLogs(serverId, scope);
  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Devlogs" description={scope === "SERVER" ? "Server-side diagnostic output" : "Player-scoped diagnostic output"} actions={<div className="flex gap-1"><Button variant={scope === "SERVER" ? "default" : "outline"} className="rounded-none" onClick={() => setScope("SERVER")}>Server side</Button><Button variant={scope === "PLAYER" ? "default" : "outline"} className="rounded-none" onClick={() => setScope("PLAYER")}>Players</Button></div>} />
      {isLoading ? <Skeleton className="h-64 w-full" /> : isError ? <p className="p-4 text-sm text-muted-foreground">Devlogs are available to Wails staff only.</p> : <div className="space-y-3">{data?.batches.map((batch) => <Card key={batch.id}><CardContent className="space-y-2 p-4"><div className="flex justify-between text-xs text-muted-foreground"><span>{batch.player?.playerName ?? "Server"}</span><span>{new Date(batch.createdAt).toLocaleString()}</span></div><pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(batch.entries, null, 2)}</pre></CardContent></Card>)}{!data?.batches.length && <p className="text-sm text-muted-foreground">No devlogs in this scope.</p>}</div>}
    </div>
  );
}
