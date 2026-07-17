"use client";

import { Download, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { downloadLatestResource } from "@/lib/api/client";
import { useVersions } from "@/lib/queries";

export default function DownloadPage() {
  const { data: versions, isLoading } = useVersions();
  const [isDownloading, setIsDownloading] = useState(false);
  const latest = versions?.[0];

  const download = async () => {
    setIsDownloading(true);
    try {
      const { blob, filename } = await downloadLatestResource();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("No release files are available yet.");
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Download" description="Latest client resource for your FiveM server" />

      <Card>
        <CardHeader>
          <CardTitle>Latest version</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          {isLoading ? (
            <Skeleton className="h-10 w-48" />
          ) : (
            <div>
              <p className="text-2xl font-bold">{latest ? `v${latest.version}` : "No release available"}</p>
              <p className="text-sm text-muted-foreground">
                {latest ? `Published ${formatDate(latest.updatedAt)}` : "Release files have not been published yet."}
              </p>
            </div>
          )}
          <Button className="rounded-none" disabled={!latest || isDownloading} onClick={download}>
            {isDownloading ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
            Download resource
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="py-4 text-sm text-muted-foreground">
          Extract this ZIP once into your server&apos;s <span className="font-mono text-foreground">resources/Wails</span> folder.
          Future releases are installed automatically from the signed files managed in the panel.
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
