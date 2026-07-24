"use client";

import { useParams } from "next/navigation";

import { OnlineBadge, TierBadge } from "@/components/status-badge";
import { HeartbeatLivenessProbe } from "@/components/heartbeat-liveness-probe";
import { Skeleton } from "@/components/ui/skeleton";
import { useLicense, useServerInfo } from "@/lib/queries";
import { useLiveChannel } from "@/lib/use-live-channel";

export default function ServerLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ serverId: string }>();
  const { data: license, isLoading: licenseLoading } = useLicense(params.serverId);
  const { data: info, isLoading: infoLoading } = useServerInfo(params.serverId);
  useLiveChannel(params.serverId);

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4 md:px-6">
        <div className="min-w-0">
          {licenseLoading ? (
            <Skeleton className="h-7 w-48" />
          ) : (
            <h1 className="page-title">{license?.serverName ?? "Unknown server"}</h1>
          )}
          <p className="mt-1 font-mono text-xs text-muted-foreground">{license?.serverIp}</p>
        </div>
        <div className="flex items-center gap-2">
          {infoLoading ? <Skeleton className="h-5 w-16" /> : <OnlineBadge isOnline={info?.isOnline ?? false} />}
          {license && <TierBadge tier={license.licenseType} />}
        </div>
      </div>
      <HeartbeatLivenessProbe licenseId={params.serverId} />
      {children}
    </div>
  );
}
