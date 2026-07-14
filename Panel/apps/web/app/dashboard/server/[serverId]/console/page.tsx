"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { useExecuteConsoleCommand, useLogs } from "@/lib/queries";
import type { ServerLogSeverity } from "@/lib/types";

const COLORS: Record<ServerLogSeverity, string> = {
  info: "text-foreground/80",
  warning: "text-amber-500",
  detection: "text-primary",
  critical: "text-red-500",
};

export default function ConsolePage() {
  const params = useParams<{ serverId: string }>();
  const { data: logs, isLoading } = useLogs(params.serverId);
  const executeCommand = useExecuteConsoleCommand(params.serverId);
  const [command, setCommand] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  function handleSubmit() {
    const trimmed = command.trim();
    if (!trimmed) return;
    executeCommand.mutate(trimmed, {
      onSuccess: () => setCommand(""),
      onError: () => toast.error("Befehl konnte nicht gesendet werden"),
    });
  }

  // Logs come newest-first from the API; the console reads top-to-bottom-oldest-to-newest.
  const ordered = logs ? [...logs].reverse() : [];

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [ordered.length]);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Live-Konsole" description="Server- und Anticheat-Log-Stream, live über WebSocket" />
      <Card className="p-0">
        <CardContent className="p-0">
          <div ref={scrollRef} className="h-[28rem] overflow-y-auto bg-black/40 p-4 font-mono text-xs leading-relaxed">
            {isLoading && <Skeleton className="h-full w-full" />}
            {!isLoading && ordered.length === 0 && (
              <p className="text-muted-foreground">Noch keine Logs für diesen Server.</p>
            )}
            {ordered.map((log) => (
              <div key={log.id} className={COLORS[log.severity]}>
                <span className="text-muted-foreground">[{formatDate(log.createdAt)}]</span> [{log.category}]{" "}
                {log.playerName ? `${log.playerName}: ` : ""}
                {log.message}
              </div>
            ))}
          </div>
          <div className="border-t p-3">
            <Input
              placeholder="Befehl eingeben und Enter drücken…"
              className="rounded-none font-mono"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSubmit();
              }}
              disabled={executeCommand.isPending}
            />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
