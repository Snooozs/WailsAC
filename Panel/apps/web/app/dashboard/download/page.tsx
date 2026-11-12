"use client";

import { Copy, Download, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { downloadLatestResource } from "@/lib/api/client";
import { useVersions } from "@/lib/queries";

const SERVER_CFG_LINES = [
  "add_ace resource.Wails command allow",
  'add_unsafe_child_process_permission "Wails"',
  'add_unsafe_worker_permission "Wails"',
  "",
  "ensure Wails",
].join("\n");

export default function DownloadPage() {
  const { data: versions, isLoading } = useVersions();
  const [isDownloading, setIsDownloading] = useState(false);
  const latest = versions?.[0];

  const copyServerCfg = async () => {
    try {
      await navigator.clipboard.writeText(SERVER_CFG_LINES);
      toast.success("server.cfg lines copied.");
    } catch {
      toast.error("Could not copy. Select the lines and copy them by hand.");
    }
  };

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
          <Button disabled={!latest || isDownloading} onClick={download}>
            {isDownloading ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
            Download resource
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Install in four steps</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm text-muted-foreground">
          <ol className="list-decimal space-y-3 pl-5">
            <li>
              The ZIP contains a folder named <span className="font-mono text-foreground">Wails</span>. Copy that folder
              into your server&apos;s <span className="font-mono text-foreground">resources</span> folder and do not
              rename it. Afterwards <span className="font-mono text-foreground">resources/Wails/fxmanifest.lua</span> exists.
            </li>
            <li>
              Add these lines to <span className="font-mono text-foreground">server.cfg</span>:
              <div className="mt-2 flex items-start justify-between gap-3 border bg-muted/40 p-3">
                <pre className="overflow-x-auto font-mono text-xs text-foreground">{SERVER_CFG_LINES}</pre>
                <Button size="sm" variant="outline" onClick={copyServerCfg}>
                  <Copy className="size-4" />
                  Copy
                </Button>
              </div>
            </li>
            <li>
              Restart the whole server (stop and start FXServer, or &quot;Restart Server&quot; in txAdmin). Restarting
              only the resource is not enough.
            </li>
            <li>
              Read the server console. Wails says what is missing. If it prints an IP address, enter it under{" "}
              <span className="text-foreground">Server Details</span> of your server here in the dashboard, without a
              port. Wails then connects by itself.
            </li>
          </ol>
          <p>
            Stuck? Type <span className="font-mono text-foreground">wails status</span> into the server console for a
            checklist, or see{" "}
            <Link className="text-foreground underline underline-offset-4" href="/docs#troubleshooting">
              Troubleshooting
            </Link>
            . The same steps are in the ZIP as <span className="font-mono text-foreground">READ-ME-FIRST.txt</span>.
            Future releases install themselves.
          </p>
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
