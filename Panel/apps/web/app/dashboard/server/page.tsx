"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { OnlineBadge, TierBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { useLicenses, useServerInfo } from "@/lib/queries";
import type { License } from "@/lib/types";

function ServerRow({ license }: { license: License }) {
  const { data: info, isLoading } = useServerInfo(license.id);

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="truncate font-semibold">{license.serverName}</p>
            {isLoading ? <Skeleton className="h-5 w-16" /> : <OnlineBadge isOnline={info?.isOnline ?? false} />}
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">{license.serverIp}</p>
        </div>
        <div className="flex items-center gap-6 text-sm">
          <div>
            <p className="text-muted-foreground">Spieler</p>
            <p className="tabular-nums">{info?.playerCount ?? 0} / {info?.maxSlots ?? "–"}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Lizenz</p>
            <TierBadge tier={license.licenseType} />
          </div>
          <div>
            <p className="text-muted-foreground">Läuft ab</p>
            <p>{license.expiresAt ? formatDate(license.expiresAt) : "Nie"}</p>
          </div>
          <Button size="sm" variant="outline" className="rounded-none" nativeButton={false} render={<Link href={`/dashboard/server/${license.id}`} />}>
            Verwalten <ArrowRight className="size-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function ServerListPage() {
  const { data: licenses, isLoading } = useLicenses();

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title="Server" description="Alle Server, die mit deinem Account verknüpft sind" />
      <div className="flex-1 space-y-3 p-4 md:p-6">
        {isLoading
          ? Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-24" />)
          : licenses?.map((license) => <ServerRow key={license.id} license={license} />)}
      </div>
    </div>
  );
}
