"use client";

import {
  Ban,
  Download,
  Drama,
  FileText,
  Gift,
  LayoutDashboard,
  Map,
  MessageSquare,
  KeyRound,
  ScreenShare,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldUser,
  ShoppingCart,
  Tag,
  Terminal,
  Ticket,
  TicketPercent,
  Users,
  ScrollText,
} from "lucide-react";
import Link from "next/link";

import { NavMain } from "@/components/nav-main";
import { NavServers, type NavServerItem } from "@/components/nav-servers";
import { NavUser } from "@/components/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useLicenses } from "@/lib/queries";
import { useSession } from "@/lib/auth-client";
import type { License } from "@/lib/types";

const mainNav = [
  { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard },
  { title: "Einlösen", url: "/dashboard/redeem", icon: Gift },
  { title: "Download", url: "/dashboard/download", icon: Download },
  { title: "Models", url: "/dashboard/models", icon: Drama },
  { title: "Shop", url: "/dashboard/shop", icon: ShoppingCart },
  { title: "Hall of Shame", url: "/cheaters", icon: ShieldAlert },
  { title: "ToS", url: "/dashboard/tos", icon: ScrollText },
];

const communicationNav = [
  { title: "Chat", url: "/dashboard/chat", icon: MessageSquare },
  { title: "Support", url: "/dashboard/tickets", icon: Ticket },
  { title: "API-Keys", url: "/dashboard/api-keys", icon: Settings },
];

const adminNav = [
  { title: "Admin-Dashboard", url: "/dashboard/admin", icon: LayoutDashboard },
  { title: "Benutzer", url: "/dashboard/admin/users", icon: Users },
  { title: "Server", url: "/dashboard/admin/servers", icon: Server },
  { title: "Versionen", url: "/dashboard/admin/versions", icon: Tag },
  { title: "Lizenzen", url: "/dashboard/admin/licenses", icon: ShieldUser },
  { title: "Redemption-Keys", url: "/dashboard/admin/redemption-keys", icon: KeyRound },
  { title: "Tickets", url: "/dashboard/admin/tickets", icon: Ticket },
  { title: "Coupons", url: "/dashboard/admin/coupons", icon: TicketPercent },
];

function buildServerNavItems(license: License) {
  const base = `/dashboard/server/${license.id}`;
  return [
    { title: "Übersicht", url: base, icon: LayoutDashboard },
    { title: "Spieler", url: `${base}/players`, icon: Users },
    { title: "Karte", url: `${base}/map`, icon: Map },
    { title: "Multistream", url: `${base}/multistream`, icon: ScreenShare },
    { title: "Bans", url: `${base}/bans`, icon: Ban },
    { title: "Konfiguration", url: `${base}/configuration`, icon: Settings },
    { title: "Lookup", url: `${base}/lookup`, icon: Search },
    { title: "Admins", url: `${base}/admins`, icon: ShieldUser },
    { title: "Logs", url: `${base}/logs`, icon: FileText },
    { title: "Konsole", url: `${base}/console`, icon: Terminal },
  ];
}

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const { data: licenses } = useLicenses();
  const { data: session } = useSession();
  const user = {
    username: session?.user?.username ?? "…",
    email: session?.user?.email ?? "",
    isAdmin: session?.user?.isAdmin ?? false,
  };

  const navServers: NavServerItem[] = (licenses ?? []).map((license) => ({
    serverId: license.id,
    serverName: license.serverName,
    isOnline: false,
    items: buildServerNavItems(license),
  }));

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link href="/dashboard" />}>
              <div className="flex aspect-square size-8 items-center justify-center bg-primary text-primary-foreground font-bold">
                W
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">Wails Panel</span>
                <span className="truncate text-xs text-muted-foreground">Kundenbereich</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={mainNav} />
        <NavMain title="Community" items={communicationNav} />
        {user.isAdmin && <NavMain title="Administration" items={adminNav} />}
        <NavServers items={navServers} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  );
}
