"use client";

import { Download } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { useVersions } from "@/lib/queries";

export default function DownloadPage() {
  const { data: versions, isLoading } = useVersions();
  const latest = versions?.[0];

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Download" description="Aktuelle Client-Resource für deinen FiveM-Server" />

      <Card>
        <CardHeader>
          <CardTitle>Aktuelle Version</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          {isLoading ? (
            <Skeleton className="h-10 w-48" />
          ) : (
            <div>
              <p className="text-2xl font-bold">v{latest?.version}</p>
              <p className="text-sm text-muted-foreground">Veröffentlicht {latest && formatDate(latest.updatedAt)}</p>
            </div>
          )}
          <Button className="rounded-none">
            <Download className="size-4" /> Resource herunterladen
          </Button>
        </CardContent>
      </Card>

      <div>
        <h2 className="mb-3 text-sm font-semibold text-muted-foreground uppercase tracking-wide">Changelog</h2>
        <div className="space-y-3">
          {versions?.map((version) => (
            <Card key={version.id}>
              <CardContent className="flex items-start justify-between gap-4 py-3">
                <div>
                  <p className="font-medium">v{version.version}</p>
                  <p className="text-sm text-muted-foreground">{version.changelog}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">{formatDate(version.updatedAt)}</span>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
