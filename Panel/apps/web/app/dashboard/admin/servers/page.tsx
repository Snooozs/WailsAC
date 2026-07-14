"use client";

import { PageHeader } from "@/components/page-header";
import { OnlineBadge } from "@/components/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useLicenses, useServerInfo } from "@/lib/queries";
import type { License } from "@/lib/types";

function ServerCard({ license }: { license: License }) {
  const { data: info, isLoading } = useServerInfo(license.id);
  return (
    <Card>
      <CardContent className="space-y-2 py-4">
        <div className="flex items-center justify-between">
          <p className="font-medium">{license.serverName}</p>
          {isLoading ? <Skeleton className="h-5 w-16" /> : <OnlineBadge isOnline={info?.isOnline ?? false} />}
        </div>
        <p className="font-mono text-xs text-muted-foreground">{license.serverIp}</p>
        <div className="flex justify-between text-sm text-muted-foreground">
          <span>Spieler</span>
          <span className="tabular-nums text-foreground">
            {info?.playerCount ?? 0} / {info?.maxSlots ?? "–"}
          </span>
        </div>
        <div className="flex justify-between text-sm text-muted-foreground">
          <span>Version</span>
          <span className="text-foreground">{info?.version ?? "–"}</span>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminServersPage() {
  const { data: licenses, isLoading } = useLicenses();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Server (global)" description="Monitoring über alle Kundenserver" />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {licenses?.map((license) => (
            <ServerCard key={license.id} license={license} />
          ))}
        </div>
      )}
    </div>
  );
}
