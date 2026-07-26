"use client";

import { ArrowLeft, CheckCircle2, ChevronDown, FileText, ShieldCheck, Users, XCircle } from "lucide-react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { ChecksSummaryBadge, OnlineBadge, SeverityBadge, VersionStatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSession } from "@/lib/auth-client";
import { formatDate, formatPlaytime, formatRelative } from "@/lib/format";
import { useLicense, useLogs, usePlayers, useServerAuditEvents, useServerDevLogs, useServerHealth, useServerInfo } from "@/lib/queries";

type DevLogScope = "SERVER" | "PLAYER";

function formatCheckName(check: string) {
  return check.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g, " ");
}

function formatDevLogTime(atMs: number) {
  return formatDate(new Date(atMs).toISOString());
}

function HealthChecks({ serverId }: { serverId: string }) {
  const { data: health, isLoading } = useServerHealth(serverId);
  const checks = Object.entries(health?.checks ?? {});

  return (
    <Card>
      <CardHeader>
        <CardTitle>Health checks</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : !health ? (
          <p className="text-sm text-muted-foreground">This server has not reported health data yet.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <ChecksSummaryBadge status={health.status} checks={health.checks} />
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">v{health.version ?? "—"}</span>
                <VersionStatusBadge onLatest={health.onLatest} />
              </div>
            </div>
            <div className="space-y-2">
              {checks.map(([name, passed]) => (
                <div key={name} className="flex items-center justify-between gap-3 text-sm">
                  <span className="capitalize">{formatCheckName(name)}</span>
                  {passed ? (
                    <span className="flex items-center gap-1.5 text-emerald-500"><CheckCircle2 className="size-4" /> Passed</span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-destructive"><XCircle className="size-4" /> Failed</span>
                  )}
                </div>
              ))}
              {checks.length === 0 && <p className="text-sm text-muted-foreground">No individual checks reported.</p>}
            </div>
            <p className="text-xs text-muted-foreground">Last health report {formatRelative(health.lastActiveAt)}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ServerDetails({ serverId }: { serverId: string }) {
  const { data: license, isLoading: licenseLoading } = useLicense(serverId);
  const { data: info, isLoading: infoLoading } = useServerInfo(serverId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Server details</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {licenseLoading || infoLoading ? (
          <Skeleton className="h-36 w-full" />
        ) : !license ? (
          <p className="text-muted-foreground">The license no longer exists.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
              <div>
                <p className="font-medium">{license.serverName}</p>
                <p className="font-mono text-xs text-muted-foreground">{license.licenseKey}</p>
              </div>
              <div className="flex items-center gap-2">
                <OnlineBadge isOnline={info?.isOnline ?? false} />
              </div>
            </div>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Bound IP</dt>
                <dd className="font-mono">{license.serverIp ?? "Not bound"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Expires</dt>
                <dd>{license.expiresAt ? formatDate(license.expiresAt) : "Never"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Players</dt>
                <dd>{info ? `${info.playerCount} / ${info.maxSlots}` : "No server report"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Last active</dt>
                <dd>{info?.lastActiveAt ? formatRelative(info.lastActiveAt) : "No server report"}</dd>
              </div>
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ServerLogs({ serverId }: { serverId: string }) {
  const { data: logs, isLoading } = useLogs(serverId);

  if (isLoading) return <Skeleton className="h-96 w-full" />;

  return (
    <Card className="p-0">
      <CardContent className="divide-y p-0">
        {logs?.map((log) => (
          <div key={log.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm">{log.message}</p>
              <p className="text-xs text-muted-foreground">
                {log.category}
                {log.playerName ? ` · ${log.playerName}` : ""} · {formatDate(log.createdAt)}
              </p>
            </div>
            <SeverityBadge severity={log.severity} />
          </div>
        ))}
        {logs?.length === 0 && <p className="p-8 text-center text-sm text-muted-foreground">No logs for this server.</p>}
      </CardContent>
    </Card>
  );
}

function Activity({ serverId }: { serverId: string }) {
  const { data: players, isLoading } = usePlayers(serverId);
  const { data: auditEvents, isLoading: auditLoading } = useServerAuditEvents(serverId);

  if (isLoading || auditLoading) return <Skeleton className="h-96 w-full" />;

  return (
    <div className="space-y-4">
      <Card className="p-0">
        <CardContent className="p-0">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div>
            <p className="font-medium">Player activity</p>
            <p className="text-xs text-muted-foreground">Permanent history of players seen on this server.</p>
          </div>
          <Badge variant="outline" className="rounded-none">{players?.length ?? 0} players</Badge>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Player</TableHead>
              <TableHead>First joined</TableHead>
              <TableHead>Last joined</TableHead>
              <TableHead>Playtime</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {players?.map((player) => (
              <TableRow key={player.id}>
                <TableCell className="font-medium">{player.playerName}</TableCell>
                <TableCell className="text-muted-foreground">{formatDate(player.firstJoin)}</TableCell>
                <TableCell className="text-muted-foreground">{formatRelative(player.lastJoin)}</TableCell>
                <TableCell>{formatPlaytime(player.playTimeMinutes)}</TableCell>
                <TableCell>
                  <Badge
                    variant="outline"
                    className={player.isBanned ? "rounded-none border-primary/50 text-primary" : "rounded-none border-emerald-500/40 text-emerald-500"}
                  >
                    {player.isBanned ? "Banned" : "Active"}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
            {players?.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="p-8 text-center text-sm text-muted-foreground">No player activity recorded yet.</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        </CardContent>
      </Card>
      <Card className="p-0">
        <CardContent className="p-0">
          <div className="border-b px-4 py-3">
            <p className="font-medium">Security and administration activity</p>
            <p className="text-xs text-muted-foreground">Append-only Panel and ingress audit trail.</p>
          </div>
          <div className="divide-y">
            {auditEvents?.map((event) => (
              <div key={event.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{event.action}</p>
                  <p className="text-xs text-muted-foreground">
                    {event.actorName ?? event.source}
                    {event.targetId ? ` · ${event.targetId}` : ""}
                  </p>
                </div>
                <div className="text-right text-xs text-muted-foreground">
                  {event.statusCode !== null && <p>HTTP {event.statusCode}</p>}
                  <p>{formatDate(event.createdAt)}</p>
                </div>
              </div>
            ))}
            {auditEvents?.length === 0 && (
              <p className="p-8 text-center text-sm text-muted-foreground">No audit events recorded yet.</p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function DevLogEntries({ serverId, scope }: { serverId: string; scope: DevLogScope }) {
  const { data, isLoading, isError } = useServerDevLogs(serverId, scope);

  if (isLoading) return <Skeleton className="h-96 w-full" />;
  if (isError) return <p className="p-4 text-sm text-muted-foreground">Devlogs are unavailable. Check the staff devlog key configuration.</p>;

  return (
    <Card className="p-0">
      <CardContent className="divide-y p-0">
        {data?.entries.map((entry) => (
          <Collapsible key={entry.id}>
            <CollapsibleTrigger
              render={<button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40" />}
            >
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
              <SeverityBadge severity={entry.severity} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{entry.message}</p>
                <p className="text-xs text-muted-foreground">
                  {entry.player?.playerName ?? "Server"} · Last {formatDevLogTime(entry.lastAtMs)}
                </p>
              </div>
              <Badge variant="outline" className="shrink-0 rounded-none tabular-nums">×{entry.count}</Badge>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="border-t bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
                <p>
                  First seen {formatDevLogTime(entry.firstAtMs)} · Last seen {formatDevLogTime(entry.lastAtMs)} · {entry.count} occurrence{entry.count === 1 ? "" : "s"}
                </p>
                <div className="mt-2 max-h-40 overflow-y-auto border bg-background">
                  {entry.occurrenceAtMs.map((atMs, index) => (
                    <p key={`${atMs}-${index}`} className="border-b px-2 py-1 last:border-b-0">{formatDevLogTime(atMs)}</p>
                  ))}
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        ))}
        {data?.entries.length === 0 && <p className="p-8 text-center text-sm text-muted-foreground">No devlogs in this scope.</p>}
      </CardContent>
    </Card>
  );
}

export default function AdminServerDetailsPage() {
  const { serverId } = useParams<{ serverId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { data: license } = useLicense(serverId);
  const [devLogScope, setDevLogScope] = useState<DevLogScope>("SERVER");
  const initialTab = searchParams.get("tab") === "devlogs" ? "devlogs" : "overview";

  if (session && !session.user.isAdmin) {
    return <p className="flex-1 p-6 text-sm text-muted-foreground">This staff view is only available to Wails admins.</p>;
  }

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title={license?.serverName ?? "Server administration"}
        description="Staff-only inspection. This does not grant customer dashboard access."
        actions={
          <Button variant="outline" className="rounded-none" onClick={() => router.push("/dashboard/admin/servers")}>
            <ArrowLeft className="size-4" /> All servers
          </Button>
        }
      />

      <Tabs defaultValue={initialTab}>
        <TabsList className="rounded-none">
          <TabsTrigger value="overview" className="rounded-none"><ShieldCheck className="size-4" /> Overview</TabsTrigger>
          <TabsTrigger value="logs" className="rounded-none"><FileText className="size-4" /> Logs</TabsTrigger>
          <TabsTrigger value="activity" className="rounded-none"><Users className="size-4" /> Activity</TabsTrigger>
          <TabsTrigger value="devlogs" className="rounded-none">Devlogs</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="grid gap-4 pt-4 lg:grid-cols-2">
          <ServerDetails serverId={serverId} />
          <HealthChecks serverId={serverId} />
        </TabsContent>
        <TabsContent value="logs" className="space-y-4 pt-4">
          <ServerLogs serverId={serverId} />
        </TabsContent>
        <TabsContent value="activity" className="space-y-4 pt-4">
          <Activity serverId={serverId} />
        </TabsContent>
        <TabsContent value="devlogs" className="space-y-4 pt-4">
          <div className="flex gap-1">
            <Button variant={devLogScope === "SERVER" ? "default" : "outline"} className="rounded-none" onClick={() => setDevLogScope("SERVER")}>
              Server side
            </Button>
            <Button variant={devLogScope === "PLAYER" ? "default" : "outline"} className="rounded-none" onClick={() => setDevLogScope("PLAYER")}>
              Players
            </Button>
          </div>
          <DevLogEntries serverId={serverId} scope={devLogScope} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
