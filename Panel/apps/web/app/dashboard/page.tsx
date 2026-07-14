"use client";

import { Activity, Ban, Server, Users } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { OnlineBadge, TierBadge } from "@/components/status-badge";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { useGlobalStats, useLicenses, useServerInfo } from "@/lib/queries";
import type { License } from "@/lib/types";

function ServerCard({ license }: { license: License }) {
  const { data: info, isLoading } = useServerInfo(license.id);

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
          <span className="text-muted-foreground">Spieler</span>
          {isLoading ? (
            <Skeleton className="h-4 w-16" />
          ) : (
            <span className="tabular-nums">
              {info?.playerCount ?? 0} / {info?.maxSlots ?? "–"}
            </span>
          )}
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Lizenz</span>
          <TierBadge tier={license.licenseType} />
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Läuft ab</span>
          <span>{license.expiresAt ? formatRelative(license.expiresAt) : "Nie"}</span>
        </div>
        <Button variant="outline" size="sm" className="w-full rounded-none" nativeButton={false} render={<Link href={`/dashboard/server/${license.id}`} />}>
          Verwalten
        </Button>
      </CardContent>
    </Card>
  );
}

export default function DashboardPage() {
  const { data: stats, isLoading: statsLoading } = useGlobalStats();
  const { data: licenses, isLoading: licensesLoading } = useLicenses();

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title="Dashboard" description="Übersicht über alle deine Wails-Server" />
      <div className="flex-1 space-y-6 p-4 md:p-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Server online" icon={Server} value={stats?.onlineServers ?? 0} isLoading={statsLoading} />
          <StatCard label="Spieler online" icon={Users} value={stats?.onlinePlayers ?? 0} isLoading={statsLoading} />
          <StatCard label="Deine Server" icon={Activity} value={stats?.totalServers ?? 0} isLoading={statsLoading} />
          <StatCard label="Bans heute" icon={Ban} value={stats?.totalBansToday ?? 0} isLoading={statsLoading} />
        </div>

        <div>
          <h2 className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            Deine Server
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
                <ServerCard key={license.id} license={license} />
              ))}
            </div>
          ) : (
            <Card>
              <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">Du hast noch keinen Server registriert.</p>
                <Button nativeButton={false} render={<Link href="/dashboard/redeem" />}>Lizenz einlösen</Button>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
