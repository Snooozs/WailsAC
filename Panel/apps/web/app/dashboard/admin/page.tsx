"use client";

import { Ban, Gift, KeyRound, Server, ShieldUser, Ticket, Users } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useAdminBanStats, useGlobalStats, useLicenses, useSystemMetrics, useTickets, useUsers } from "@/lib/queries";

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  return `${hours}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function SystemMetricsCard() {
  const { data: metrics } = useSystemMetrics();

  return (
    <Card>
      <CardHeader>
        <CardTitle>System</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!metrics ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>CPU ({metrics.cpu.cores} cores)</span>
                <span>{metrics.cpu.percent}%</span>
              </div>
              <Progress value={metrics.cpu.percent} className="h-1.5 rounded-none" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>RAM</span>
                <span>
                  {metrics.ram.usedGB} / {metrics.ram.totalGB} GB
                </span>
              </div>
              <Progress value={metrics.ram.percent} className="h-1.5 rounded-none" />
            </div>
            {metrics.disk.totalGB > 0 && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Disk</span>
                  <span>
                    {metrics.disk.usedGB} / {metrics.disk.totalGB} GB
                  </span>
                </div>
                <Progress value={metrics.disk.percent} className="h-1.5 rounded-none" />
              </div>
            )}
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Network</span>
              <span>{metrics.network.available ? `↓${metrics.network.inKBs} / ↑${metrics.network.outKBs} KB/s` : "n/a"}</span>
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Uptime</span>
              <span>{formatUptime(metrics.uptime)}</span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function QuickActionsCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Quick Actions</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <Button variant="outline" className="w-full justify-start rounded-none" nativeButton={false} render={<Link href="/dashboard/admin/users" />}>
          <Users className="size-4" /> Manage users
        </Button>
        <Button variant="outline" className="w-full justify-start rounded-none" nativeButton={false} render={<Link href="/dashboard/admin/servers" />}>
          <KeyRound className="size-4" /> Generate redemption keys
        </Button>
        <Button variant="outline" className="w-full justify-start rounded-none" nativeButton={false} render={<Link href="/dashboard/admin/tickets" />}>
          <Ticket className="size-4" /> Support queue
        </Button>
        <Button variant="outline" className="w-full justify-start rounded-none" nativeButton={false} render={<Link href="/dashboard/admin/coupons" />}>
          <Gift className="size-4" /> Manage coupons
        </Button>
      </CardContent>
    </Card>
  );
}

export default function AdminOverviewPage() {
  const { data: stats, isLoading: statsLoading } = useGlobalStats();
  const { data: banStats, isLoading: banStatsLoading } = useAdminBanStats();
  const { data: licenses, isLoading: licensesLoading } = useLicenses();
  const { data: users, isLoading: usersLoading } = useUsers();
  const { data: tickets, isLoading: ticketsLoading } = useTickets();

  const openTickets = tickets?.filter((t) => t.status !== "CLOSED").length ?? 0;

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Admin Dashboard" description="Global overview of all customers, servers, and licenses" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Server (global)" icon={Server} value={licenses?.length ?? 0} isLoading={licensesLoading} />
        <StatCard label="Server online" icon={ShieldUser} value={stats?.onlineServers ?? 0} isLoading={statsLoading} />
        <StatCard label="Registered users" icon={Users} value={users?.length ?? 0} isLoading={usersLoading} />
        <StatCard label="Open tickets" icon={Ticket} value={openTickets} isLoading={ticketsLoading} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-4">
          <StatCard label="Bans today (global)" icon={Ban} value={banStats?.totalBansToday ?? 0} isLoading={banStatsLoading} />
          <StatCard label="All bans (global)" icon={Ban} value={banStats?.totalBans ?? 0} isLoading={banStatsLoading} />
        </div>
        <StatCard label="Suspended licenses" icon={Ban} value={licenses?.filter((l) => l.isBanned).length ?? 0} isLoading={licensesLoading} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <SystemMetricsCard />
        <QuickActionsCard />
      </div>
    </div>
  );
}
