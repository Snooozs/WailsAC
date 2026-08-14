"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Area, AreaChart, CartesianGrid, XAxis } from "recharts";
import { toast } from "sonner";
import { KeyRound, ShieldAlert, ShieldCheck } from "lucide-react";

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
import { useSession } from "@/lib/auth-client";
import {
  useBans,
  useCancelInstallationEnrollment,
  useInstallationIdentityStatus,
  useLicense,
  useLogs,
  usePlayers,
  useServerHealth,
  useServerInfo,
  useServerMetrics,
  useStartInstallationEnrollment,
  useUpdateLicenseSettings,
} from "@/lib/queries";

const chartConfig = {
  playerCount: { label: "Players", color: "var(--chart-1)" },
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
          This IP selects the license at startup. Every other IP is rejected, and the selected
          license must still be proven by its enrolled installation identity.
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
                No IP has been set yet — the anticheat cannot authenticate right now.
              </div>
            )}
            <div className="flex max-w-sm items-end gap-2">
              <div className="flex-1 space-y-2">
                <Label htmlFor="serverIp">IPv4/IPv6 address of your FiveM server</Label>
                <Input
                  id="serverIp"
                  placeholder="e.g. 203.0.113.5"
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
                        toast.success("Server IP saved");
                      },
                      onError: (error: unknown) => {
                        const message = error instanceof Error ? error.message : "";
                        toast.error(
                          message === "ip_already_in_use"
                            ? "This IP is already used by another license"
                            : "Invalid IP address"
                        );
                      },
                    }
                  )
                }
              >
                {updateSettings.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function InstallationIdentityCard({ licenseId }: { licenseId: string }) {
  const { data: status, isLoading } = useInstallationIdentityStatus(licenseId);
  const startEnrollment = useStartInstallationEnrollment(licenseId);
  const cancelEnrollment = useCancelInstallationEnrollment(licenseId);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!isLoading && status === null) return null;
  const expiresAt = status?.enrollmentExpiresAt
    ? new Date(status.enrollmentExpiresAt).getTime()
    : 0;
  const windowActive = expiresAt > now;
  const secondsRemaining = Math.max(0, Math.ceil((expiresAt - now) / 1_000));
  const enrolled = status?.state === "enrolled";
  const inconsistent = status?.state === "inconsistent";
  const pending = startEnrollment.isPending || cancelEnrollment.isPending;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Installation identity</CardTitle>
        <CardDescription>
          Binds this license to one cryptographic Wails installation in addition to its server IP.
          Public keys and key IDs are never exposed by the Panel API.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : (
          <>
            <div className="flex items-start gap-3 border px-3 py-3">
              {enrolled ? (
                <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-500" />
              ) : (
                <KeyRound className="mt-0.5 size-5 shrink-0 text-amber-500" />
              )}
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium">
                  {inconsistent
                    ? "Installation identity needs support"
                    : enrolled
                      ? "Cryptographic identity enrolled"
                      : "Enrollment required"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {inconsistent
                    ? "The stored identity is incomplete and authentication remains fail-closed."
                    : enrolled
                      ? "A different installation is rejected unless you explicitly open a rotation window."
                      : "Open a short enrollment window, then start or restart Wails."}
                </p>
                {status?.enrolledAt && (
                  <p className="text-xs text-muted-foreground">
                    Enrolled {formatRelative(status.enrolledAt)}
                  </p>
                )}
              </div>
            </div>

            {windowActive && (
              <div className="border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-500">
                {status?.rotationPending ? "Rotation" : "Enrollment"} window open for {secondsRemaining}s.
                Start or restart Wails now; successful enrollment closes it immediately.
              </div>
            )}

            {!inconsistent && (
              <div className="flex flex-wrap gap-2">
                {windowActive ? (
                  <Button
                    variant="outline"
                    className="rounded-none"
                    disabled={pending}
                    onClick={() => cancelEnrollment.mutate(undefined, {
                      onSuccess: () => toast.success("Enrollment window closed"),
                      onError: () => toast.error("Could not close the enrollment window"),
                    })}
                  >
                    {cancelEnrollment.isPending ? "Closingâ€¦" : "Cancel window"}
                  </Button>
                ) : (
                  <Button
                    className="rounded-none"
                    disabled={pending}
                    onClick={() => {
                      if (enrolled && !window.confirm(
                        "Rotate the installation identity? The current ingress session will close and Wails will create a new local key on its next authentication."
                      )) return;
                      startEnrollment.mutate(enrolled, {
                        onSuccess: () => toast.success(
                          enrolled
                            ? "Rotation window open for 5 minutes"
                            : "Enrollment window open for 5 minutes"
                        ),
                        onError: () => toast.error("Could not open the enrollment window"),
                      });
                    }}
                  >
                    {startEnrollment.isPending
                      ? "Openingâ€¦"
                      : enrolled
                        ? "Rotate identity"
                        : "Open 5-minute enrollment"}
                  </Button>
                )}
              </div>
            )}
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
        <CardTitle>Automatic ban receipt</CardTitle>
        <CardDescription>
          Every automatic ban permanently records the ban ID, rule version, evidence hash, and this Discord link.
          Appeals are handled exclusively through your server&apos;s Discord, not by Wails.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-9 w-full max-w-sm" />
        ) : (
          <div className="flex max-w-xl flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label htmlFor="appealDiscordUrl">Your server&apos;s Discord invite link</Label>
              <Input
                id="appealDiscordUrl"
                type="url"
                placeholder="https://discord.gg/your-server"
                className="rounded-none"
                value={appealDiscordUrl}
                onChange={(e) => setAppealDiscordUrlOverride(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Leave blank to stop attaching the link to future receipts.</p>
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
                      toast.success("Discord link for ban receipts saved");
                    },
                    onError: () => toast.error("Please use a valid Discord invite link (https://discord.gg/...)")
                  }
                )
              }
            >
              {updateSettings.isPending ? "Saving…" : "Save"}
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
          Anticheat client self-check results (invoker/anti-tamper) from the latest report.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !health ? (
          <p className="text-sm text-muted-foreground">No health report received yet.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Version</span>
                <span className="font-medium">{health.version ?? "–"}</span>
                <VersionStatusBadge onLatest={health.onLatest} />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Status</span>
                <ChecksSummaryBadge status={health.status} checks={health.checks} />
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
                      {passed ? "OK" : "Error"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">Last reported {formatRelative(health.lastActiveAt)}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function ServerOverviewPage() {
  const params = useParams<{ serverId: string }>();
  const { data: session } = useSession();
  const { data: info, isLoading: infoLoading } = useServerInfo(params.serverId);
  const { data: metrics, isLoading: metricsLoading } = useServerMetrics(params.serverId);
  const { data: bans } = useBans(params.serverId);
  const { data: logs } = useLogs(params.serverId);
  const { data: players } = usePlayers(params.serverId);

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <ServerDetailsCard licenseId={params.serverId} />
      <InstallationIdentityCard licenseId={params.serverId} />
      <BanReceiptSettingsCard licenseId={params.serverId} />

      <div className="grid gap-4 sm:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Players online</CardTitle>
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
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Players ever seen</CardTitle></CardHeader>
          <CardContent><div className="text-2xl font-bold tabular-nums">{players?.length ?? 0}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Active bans</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{bans?.filter((ban) => !ban.revokedAt).length ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Anticheat version</CardTitle>
          </CardHeader>
          <CardContent>
            {infoLoading ? <Skeleton className="h-8 w-20" /> : <div className="text-2xl font-bold">{info?.version}</div>}
          </CardContent>
        </Card>
      </div>

      {session?.user?.isAdmin && <HealthCard licenseId={params.serverId} />}

      <Card>
        <CardHeader>
          <CardTitle>Player activity (30 days)</CardTitle>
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
                  tickFormatter={(v) => new Date(v).toLocaleDateString("en-US", { day: "2-digit", month: "2-digit" })}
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
          <CardTitle>Latest events</CardTitle>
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
