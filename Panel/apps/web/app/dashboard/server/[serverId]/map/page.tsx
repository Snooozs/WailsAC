"use client";

import { Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { useParams } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { useLivePlayers } from "@/lib/queries";

// three.js and the map engine only load on this page, and only in the browser.
const LiveMap3D = dynamic(() => import("@/components/map3d/live-map-3d").then((module) => module.LiveMap3D), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center rounded-2xl border bg-card/40 text-sm text-muted-foreground">
      <Loader2 className="mr-2 size-4 animate-spin" /> Starting the map
    </div>
  ),
});

export default function MapPage() {
  const params = useParams<{ serverId: string }>();
  const { data: livePlayers } = useLivePlayers(params.serverId);

  return (
    <div className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <PageHeader title="Live Map" description="Every connected player on a 3D map of San Andreas, updated live" />
      <div className="min-h-[540px] flex-1">
        <div className="h-[calc(100svh-19rem)] min-h-[540px]">
          <LiveMap3D licenseId={params.serverId} players={livePlayers ?? []} />
        </div>
      </div>
    </div>
  );
}
