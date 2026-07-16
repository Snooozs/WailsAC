"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, XAxis } from "recharts";
import { toast } from "sonner";
import { ShieldAlert } from "lucide-react";

import { ChecksSummaryBadge, SeverityBadge, VersionStatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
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
import { cn } from "@/lib/utils";
import {
  useBans,
  useLicense,
  useLogs,
  useServerHealth,
  useServerInfo,
  useServerMetrics,
  useUpdateLicenseSettings,
} from "@/lib/queries";

const chartConfig = {
  playerCount: { label: "Spieler", color: "var(--chart-1)" },
} satisfies ChartConfig;

function ServerDetailsCard({ licenseId }: { licenseId: string }) {
  const { data: license, isLoading } = useLicense(licenseId);
  const updateSettings = useUpdateLicenseSettings(licenseId);
  const [serverIpOverride, setServerIpOverride] = useState<string | null>(null);
  const serverIp = serverIpOverride ?? license?.serverIp ?? "";

  const hasUnsavedChange = Boolean(license) && serverIp !== (license?.serverIp ?? "");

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
                  onChange={(e) => setServerIpOverride(e.target.value)}
                />
              </div>
              <Button
                className="rounded-none"
                disabled={!hasUnsavedChange || updateSettings.isPending}
                onClick={() =>
                  updateSettings.mutate(
                    { serverIp },
                    {
                      onSuccess: () => {
                        setServerIpOverride(null);
                        toast.success("Server-IP gespeichert");
                      },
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

function BanReceiptSettingsCard({ licenseId }: { licenseId: string }) {
  const { data: license, isLoading } = useLicense(licenseId);
  const updateSettings = useUpdateLicenseSettings(licenseId);
  const [appealDiscordUrlOverride, setAppealDiscordUrlOverride] = useState<string | null>(null);
  const appealDiscordUrl = appealDiscordUrlOverride ?? license?.appealDiscordUrl ?? "";
  const hasUnsavedChange = Boolean(license) && appealDiscordUrl !== (license?.appealDiscordUrl ?? "");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Automatischer Ban-Receipt</CardTitle>
        <CardDescription>
          Jeder automatische Ban speichert Ban-ID, Regelversion, Evidenz-Hash und diesen Discord-Link dauerhaft.
          Einsprüche laufen ausschließlich über den Discord deines Servers, nicht über Wails.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-9 w-full max-w-sm" />
        ) : (
          <div className="flex max-w-xl flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label htmlFor="appealDiscordUrl">Discord-Einladungslink deines Servers</Label>
              <Input
                id="appealDiscordUrl"
                type="url"
                placeholder="https://discord.gg/dein-server"
                className="rounded-none"
                value={appealDiscordUrl}
                onChange={(e) => setAppealDiscordUrlOverride(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Leer lassen, um den Link künftig nicht mehr anzuhängen.</p>
            </div>
            <Button
              className="rounded-none"
              disabled={!hasUnsavedChange || updateSettings.isPending}
              onClick={() =>
                updateSettings.mutate(
                  { appealDiscordUrl },
                  {
                    onSuccess: () => {
                      setAppealDiscordUrlOverride(null);
                      toast.success("Discord-Link für Ban-Receipts gespeichert");
                    },
                    onError: () => toast.error("Bitte nutze einen gültigen Discord-Einladungslink (https://discord.gg/...)")
                  }
                )
              }
            >
              {updateSettings.isPending ? "Speichertâ€¦" : "Speichern"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function HealthCard({ licenseId }: { licenseId: string }) {
  const { data: health, isLoading } = useServerHealth(licenseId);
  const checks = Object.entries(health?.checks ?? {});

  return (
    <Card>
      <CardHeader>
        <CardTitle>Health / Status</CardTitle>
        <CardDescription>
          Selbstcheck-Ergebnisse des Anticheat-Clients (Invoker/Anti-Tamper) beim letzten Report.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !health ? (
          <p className="text-sm text-muted-foreground">Noch kein Health-Report empfangen.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Version</span>
                <span className="font-medium">{health.version ?? "–"}</span>
                <VersionStatusBadge onLatest={health.onLatest} />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Checks</span>
                <ChecksSummaryBadge checks={health.checks} />
              </div>
            </div>
            {checks.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2">
                {checks.map(([name, passed]) => (
                  <div key={name} className="flex items-center justify-between gap-2 border px-3 py-2 text-sm">
                    <span className="truncate font-mono text-xs">{name}</span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "rounded-none",
                        passed ? "border-emerald-500/40 text-emerald-500" : "border-red-600/60 text-red-500"
                      )}
                    >
                      {passed ? "OK" : "Fehler"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">Zuletzt gemeldet {formatRelative(health.lastActiveAt)}</p>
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
      <BanReceiptSettingsCard licenseId={params.serverId} />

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

      <HealthCard licenseId={params.serverId} />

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
