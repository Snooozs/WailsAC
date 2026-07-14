"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MAP_STYLES, type MapStyleId } from "@/lib/map/coordinate-utils";
import { useLivePlayers } from "@/lib/queries";

// Leaflet touches `window` at import time — must stay out of the server render entirely.
const GtaMap = dynamic(() => import("@/components/gta-map").then((m) => m.GtaMap), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full" />,
});

export default function MapPage() {
  const params = useParams<{ serverId: string }>();
  const { data: players, isLoading } = useLivePlayers(params.serverId);
  const [style, setStyle] = useState<MapStyleId>("atlas");

  return (
    <div className="flex flex-1 flex-col space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader title="Live-Karte" description={`${players?.length ?? 0} Spieler live getrackt`} />
        <Tabs value={style} onValueChange={(v) => setStyle(v as MapStyleId)}>
          <TabsList className="rounded-none">
            {(Object.keys(MAP_STYLES) as MapStyleId[]).map((id) => (
              <TabsTrigger key={id} value={id} className="rounded-none">
                {MAP_STYLES[id].label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <Card className="min-h-0 flex-1 p-0">
        <CardContent className="h-full min-h-[500px] p-0">
          {isLoading ? (
            <Skeleton className="h-full w-full" />
          ) : (
            <GtaMap players={players ?? []} style={style} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
