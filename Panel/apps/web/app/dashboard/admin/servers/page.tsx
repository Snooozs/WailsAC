"use client";

import { CheckCircle2, Search, Server, ShieldCheck, ShieldX, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { ChecksSummaryBadge, OnlineBadge, VersionStatusBadge } from "@/components/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRelative } from "@/lib/format";
import { useCreateLicense, useLicenses, useServerHealthOverview, useServerInfo } from "@/lib/queries";
import type { License } from "@/lib/types";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

function ServerCard({ license }: { license: License }) {
  const { data: info, isLoading } = useServerInfo(license.id);
  const router = useRouter();
  return (
    <Card className="cursor-pointer transition-colors hover:bg-muted/40" onClick={() => router.push(`/dashboard/server/${license.id}`)}>
      <CardContent className="space-y-2 py-4">
        <div className="flex items-center justify-between">
          <p className="font-medium">{license.serverName}</p>
          {isLoading ? <Skeleton className="h-5 w-16" /> : <OnlineBadge isOnline={info?.isOnline ?? false} />}
        </div>
        <p className="font-mono text-xs text-muted-foreground">{license.serverIp}</p>
        <div className="flex justify-between text-sm text-muted-foreground">
          <span>Players</span>
          <span className="tabular-nums text-foreground">
            {info?.playerCount ?? 0} / {info?.maxSlots ?? "–"}
          </span>
        </div>
        <div className="flex justify-between text-sm text-muted-foreground">
          <span>Version</span>
          <span className="text-foreground">{info?.version ?? "–"}</span>
        </div>
      </CardContent>
    </Card>
  );
}

function ServerHealthSection() {
  const { data: overview, isLoading } = useServerHealthOverview();
  const router = useRouter();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Server Status</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Total servers" icon={Server} value={overview?.total ?? 0} isLoading={isLoading} />
          <StatCard
            label="On latest version"
            icon={CheckCircle2}
            value={overview?.onLatest ?? 0}
            hint={overview ? `${overview.outdated} outdated · v${overview.latestVersion ?? "–"} current` : undefined}
            isLoading={isLoading}
          />
          <StatCard label="All checks passed" icon={ShieldCheck} value={overview?.allPassed ?? 0} isLoading={isLoading} />
          <StatCard
            label="With failures"
            icon={ShieldX}
            value={overview?.failing ?? 0}
            hint={overview && overview.failing > 0 ? "Details in the table" : undefined}
            isLoading={isLoading}
          />
        </div>

        {isLoading ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <div className="border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Server</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Checks</TableHead>
                  <TableHead>Players</TableHead>
                  <TableHead>Last active</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview?.servers.map((server) => (
                  <TableRow
                    key={server.licenseId}
                    className="cursor-pointer"
                    onClick={() => router.push(`/dashboard/server/${server.licenseId}`)}
                  >
                    <TableCell className="font-medium">{server.serverName ?? "Unknown server"}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="text-muted-foreground">{server.version ?? "–"}</span>
                        <VersionStatusBadge onLatest={server.onLatest} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <ChecksSummaryBadge status={server.status} checks={server.checks} />
                    </TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{server.playerCount}</TableCell>
                    <TableCell className="text-muted-foreground">{formatRelative(server.lastActiveAt)}</TableCell>
                  </TableRow>
                ))}
                {overview?.servers.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground">
                      No servers have reported yet.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminServersPage() {
  const [search, setSearch] = useState("");
  const [serverName, setServerName] = useState("");
  const [licenseType, setLicenseType] = useState<License["licenseType"]>("TRIAL");
  const { data: licenses, isLoading } = useLicenses(search);
  const createLicense = useCreateLicense();

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Servers" description="Search, create and inspect every Wails server" actions={<div className="flex gap-2"><Input value={serverName} onChange={(e) => setServerName(e.target.value)} placeholder="New server name" className="w-48 rounded-none" /><select value={licenseType} onChange={(e) => setLicenseType(e.target.value as License["licenseType"])} className="h-9 border bg-background px-2 text-sm"><option value="TRIAL">Trial</option><option value="BASIC">Basic</option><option value="PRO">Pro</option><option value="BUSINESS">Business</option><option value="ENTERPRISE">Enterprise</option><option value="LIFETIME">Lifetime</option></select><Button className="rounded-none" disabled={!serverName.trim() || createLicense.isPending} onClick={() => createLicense.mutate({ serverName: serverName.trim(), licenseType }, { onSuccess: () => { setServerName(""); toast.success("License created"); }, onError: () => toast.error("Could not create license") })}><Plus className="size-4" />Create</Button></div>} />
      <div className="relative max-w-sm"><Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" /><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Server name or license key" className="rounded-none pl-8" /></div>
      <ServerHealthSection />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {licenses?.map((license) => (
            <ServerCard key={license.id} license={license} />
          ))}
        </div>
      )}
    </div>
  );
}
