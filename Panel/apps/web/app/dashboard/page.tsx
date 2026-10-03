"use client";

import { Ban, Gavel, Server, Users } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { OnlineBadge } from "@/components/status-badge";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { useGlobalStats, useLicenses, useServerInfos } from "@/lib/queries";
import type { License, ServerInfo } from "@/lib/types";

function ServerCard({ license, info, isLoading }: { license: License; info?: ServerInfo; isLoading: boolean }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">{license.serverName}</CardTitle>
          <p className="mt-1 font-mono text-xs text-muted-foreground">{license.serverIp}</p>
        </div>
        {isLoading ? <Skeleton className="h-5 w-16" /> : <OnlineBadge isOnline={info?.isOnline ?? false} />}
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Players</span>
          {isLoading ? (
            <Skeleton className="h-4 w-16" />
          ) : (
            <span className="tabular-nums">
              {info?.playerCount ?? 0} / {info?.maxSlots ?? "–"}
            </span>
          )}
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Expires</span>
          <span>{license.expiresAt ? formatRelative(license.expiresAt) : "Never"}</span>
        </div>
        <Button variant="outline" size="sm" className="w-full rounded-none" nativeButton={false} render={<Link href={`/dashboard/server/${license.id}`} />}>
          Manage
        </Button>
      </CardContent>
    </Card>
  );
}

export default function DashboardPage() {
  const { data: stats, isLoading: statsLoading } = useGlobalStats();
  const { data: licenses, isLoading: licensesLoading } = useLicenses();
  const { data: serverInfos, isLoading: serverInfosLoading } = useServerInfos();

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title="Dashboard" description="Live numbers across every Wails server, plus your own servers" />
      <div className="flex-1 space-y-6 p-4 md:p-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Total bans" icon={Gavel} value={stats?.totalBans ?? 0} isLoading={statsLoading} />
          <StatCard label="Bans today" icon={Ban} value={stats?.totalBansToday ?? 0} isLoading={statsLoading} />
          <StatCard label="Servers online" icon={Server} value={stats?.onlineServers ?? 0} isLoading={statsLoading} />
          <StatCard label="Players online" icon={Users} value={stats?.onlinePlayers ?? 0} isLoading={statsLoading} />
        </div>

        <div>
          <h2 className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Your servers
          </h2>
          {licensesLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-48" />
              ))}
            </div>
          ) : licenses && licenses.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {licenses.map((license) => (
                <ServerCard
                  key={license.id}
                  license={license}
                  info={serverInfos?.find((info) => info.licenseId === license.id)}
                  isLoading={serverInfosLoading}
                />
              ))}
            </div>
          ) : (
            <Card>
              <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">You have not registered a server yet.</p>
                <Button nativeButton={false} render={<Link href="/dashboard/redeem" />}>Redeem a license</Button>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
