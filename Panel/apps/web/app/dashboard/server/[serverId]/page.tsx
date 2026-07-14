"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Area, AreaChart, CartesianGrid, XAxis } from "recharts";
import { toast } from "sonner";
import { ShieldAlert } from "lucide-react";

import { SeverityBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { useBans, useLicense, useLogs, useServerInfo, useServerMetrics, useUpdateLicenseSettings } from "@/lib/queries";

const chartConfig = {
  playerCount: { label: "Spieler", color: "var(--chart-1)" },
} satisfies ChartConfig;

function ServerDetailsCard({ licenseId }: { licenseId: string }) {
  const { data: license, isLoading } = useLicense(licenseId);
  const updateSettings = useUpdateLicenseSettings(licenseId);
  const [serverIp, setServerIp] = useState("");

  useEffect(() => {
    if (license) setServerIp(license.serverIp ?? "");
  }, [license]);

  const hasUnsavedChange = license && serverIp !== (license.serverIp ?? "");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Server-IP</CardTitle>
        <CardDescription>
          Der Anticheat authentifiziert sich beim Start nur von dieser IP aus – jede andere IP wird
          abgelehnt, auch mit gültigem Lizenzschlüssel.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-9 w-full max-w-sm" />
        ) : (
          <>
            {!license?.serverIp && (
              <div className="flex items-center gap-2 border border-primary/40 bg-primary/10 px-3 py-2 text-sm text-primary">
                <ShieldAlert className="size-4 shrink-0" />
                Noch keine IP gesetzt – der Anticheat kann sich aktuell nicht authentifizieren.
              </div>
            )}
            <div className="flex max-w-sm items-end gap-2">
              <div className="flex-1 space-y-2">
                <Label htmlFor="serverIp">IPv4/IPv6-Adresse deines FiveM-Servers</Label>
                <Input
                  id="serverIp"
                  placeholder="z.B. 203.0.113.5"
                  className="rounded-none font-mono"
                  value={serverIp}
                  onChange={(e) => setServerIp(e.target.value)}
                />
              </div>
              <Button
                className="rounded-none"
                disabled={!hasUnsavedChange || updateSettings.isPending}
                onClick={() =>
                  updateSettings.mutate(
                    { serverIp },
                    {
                      onSuccess: () => toast.success("Server-IP gespeichert"),
                      onError: (error: unknown) => {
                        const message = error instanceof Error ? error.message : "";
                        toast.error(
                          message === "ip_already_in_use"
                            ? "Diese IP wird bereits von einer anderen Lizenz genutzt"
                            : "Ungültige IP-Adresse"
                        );
                      },
                    }
                  )
                }
              >
                {updateSettings.isPending ? "Speichert…" : "Speichern"}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function ServerOverviewPage() {
  const params = useParams<{ serverId: string }>();
  const { data: info, isLoading: infoLoading } = useServerInfo(params.serverId);
  const { data: metrics, isLoading: metricsLoading } = useServerMetrics(params.serverId);
  const { data: bans } = useBans(params.serverId);
  const { data: logs } = useLogs(params.serverId);

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <ServerDetailsCard licenseId={params.serverId} />

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Spieler online</CardTitle>
          </CardHeader>
          <CardContent>
            {infoLoading ? (
              <Skeleton className="h-8 w-20" />
            ) : (
              <div className="text-2xl font-bold tabular-nums">
                {info?.playerCount ?? 0} / {info?.maxSlots ?? "–"}
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Aktive Bans</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{bans?.length ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Anticheat-Version</CardTitle>
          </CardHeader>
          <CardContent>
            {infoLoading ? <Skeleton className="h-8 w-20" /> : <div className="text-2xl font-bold">{info?.version}</div>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Spieleraktivität (30 Tage)</CardTitle>
        </CardHeader>
        <CardContent>
          {metricsLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <ChartContainer config={chartConfig} className="h-64 w-full">
              <AreaChart data={metrics}>
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={(v) => new Date(v).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Area
                  dataKey="playerCount"
                  type="monotone"
                  fill="var(--color-playerCount)"
                  fillOpacity={0.2}
                  stroke="var(--color-playerCount)"
                />
              </AreaChart>
            </ChartContainer>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Letzte Ereignisse</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {logs?.slice(0, 8).map((log) => (
            <div key={log.id} className="flex items-center justify-between gap-3 border-b pb-3 last:border-0 last:pb-0">
              <div className="min-w-0">
                <p className="truncate text-sm">{log.message}</p>
                <p className="text-xs text-muted-foreground">
                  {log.playerName ? `${log.playerName} · ` : ""}
                  {formatRelative(log.createdAt)}
                </p>
              </div>
              <SeverityBadge severity={log.severity} />
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
