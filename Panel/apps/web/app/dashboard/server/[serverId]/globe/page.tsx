"use client";

import { Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { useParams } from "next/navigation";

import { PageHeader } from "@/components/page-header";

// The map library and the globe engine only load on this page, and only in the browser.
const GlobeView = dynamic(() => import("@/components/globe/globe-view").then((module) => module.GlobeView), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center rounded-2xl border bg-card/40 text-sm text-muted-foreground">
      <Loader2 className="mr-2 size-4 animate-spin" /> Starting the globe
    </div>
  ),
});

export default function GlobePage() {
  const params = useParams<{ serverId: string }>();

  return (
    <div className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <PageHeader title="Globe" description="Where your players join from. Locations are blurred to an area of about 5 km before they reach the dashboard." />
      <div className="min-h-[540px] flex-1">
        <div className="h-[calc(100svh-19rem)] min-h-[540px]">
          <GlobeView licenseId={params.serverId} />
        </div>
      </div>
    </div>
  );
}
