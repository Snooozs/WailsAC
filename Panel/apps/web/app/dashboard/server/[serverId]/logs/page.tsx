"use client";

import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { SeverityBadge } from "@/components/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate } from "@/lib/format";
import { useLogs } from "@/lib/queries";
import type { ServerLog } from "@/lib/types";

const TABS: { value: ServerLog["severity"] | "all"; label: string }[] = [
  { value: "all", label: "Alle" },
  { value: "detection", label: "Detections" },
  { value: "warning", label: "Warnungen" },
  { value: "critical", label: "Kritisch" },
  { value: "info", label: "Info" },
];

export default function LogsPage() {
  const params = useParams<{ serverId: string }>();
  const [tab, setTab] = useState<ServerLog["severity"] | "all">("all");
  const { data: logs, isLoading } = useLogs(params.serverId, tab === "all" ? undefined : tab);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Logs" description="System- und Anticheat-Ereignisse dieses Servers" />

      <Tabs value={tab} onValueChange={(v) => setTab(v as ServerLog["severity"] | "all")}>
        <TabsList className="rounded-none">
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="rounded-none">
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card className="p-0">
          <CardContent className="divide-y p-0">
            {logs?.map((log) => (
              <div key={log.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm">{log.message}</p>
                  <p className="text-xs text-muted-foreground">
                    {log.category}
                    {log.playerName ? ` · ${log.playerName}` : ""} · {formatDate(log.createdAt)}
                  </p>
                </div>
                <SeverityBadge severity={log.severity} />
              </div>
            ))}
            {logs?.length === 0 && (
              <p className="p-8 text-center text-sm text-muted-foreground">Keine Logs in dieser Kategorie.</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
