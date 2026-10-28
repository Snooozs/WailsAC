"use client";

import {
  Ban,
  BookOpen,
  Download,
  Drama,
  FileText,
  Gift,
  Globe,
  KeyRound,
  LayoutDashboard,
  Mail,
  Map as MapIcon,
  ScreenShare,
  Search,
  Server,
  Settings,
  ShieldOff,
  ShieldUser,
  ShoppingCart,
  Tag,
  Terminal,
  TicketPercent,
  UserSearch,
  Users,
  ScrollText,
} from "lucide-react";
import Image from "next/image";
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
import { useLicenses, useServerInfos } from "@/lib/queries";
import { useSession } from "@/lib/auth-client";
import type { License } from "@/lib/types";

const mainNav = [
  { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard },
];

const licenseNav = [
  { title: "Get a license", url: "/dashboard/shop", icon: ShoppingCart },
  { title: "Redeem", url: "/dashboard/redeem", icon: Gift },
  { title: "Download", url: "/dashboard/download", icon: Download },
];

const toolsNav = [
  { title: "Models", url: "/dashboard/models", icon: Drama },
  { title: "API-Keys", url: "/dashboard/api-keys", icon: KeyRound },
];

const helpNav = [
  { title: "Docs", url: "/docs", icon: BookOpen },
  { title: "ToS", url: "/dashboard/tos", icon: ScrollText },
];

const adminNav = [
  { title: "Admin-Dashboard", url: "/dashboard/admin", icon: LayoutDashboard },
  { title: "Users", url: "/dashboard/admin/users", icon: Users },
  { title: "Find customer", url: "/dashboard/admin/find-customer", icon: UserSearch },
  { title: "Mail", url: "/dashboard/admin/mail", icon: Mail },
  { title: "Server", url: "/dashboard/admin/servers", icon: Server },
  { title: "Versions", url: "/dashboard/admin/versions", icon: Tag },
  { title: "Coupons", url: "/dashboard/admin/coupons", icon: TicketPercent },
];

function buildServerNavItems(license: License) {
  const base = `/dashboard/server/${license.id}`;
  return [
    { title: "Overview", url: base, icon: LayoutDashboard },
    { title: "Players", url: `${base}/players`, icon: Users },
    { title: "Multistream", url: `${base}/multistream`, icon: ScreenShare },
    { title: "Map", url: `${base}/map`, icon: MapIcon },
    { title: "Globe", url: `${base}/globe`, icon: Globe },
    { title: "Bans", url: `${base}/bans`, icon: Ban },
    { title: "Configuration", url: `${base}/configuration`, icon: Settings },
    { title: "Lookup", url: `${base}/lookup`, icon: Search },
    { title: "Bypass", url: `${base}/bypass`, icon: ShieldOff },
    { title: "Admins", url: `${base}/admins`, icon: ShieldUser },
    { title: "Logs", url: `${base}/logs`, icon: FileText },
    { title: "Console", url: `${base}/console`, icon: Terminal },
  ];
}

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const { data: licenses } = useLicenses();
  const { data: serverInfos } = useServerInfos();
  const { data: session } = useSession();
  const user = {
    username: session?.user?.username ?? "…",
    email: session?.user?.email ?? "",
    isAdmin: session?.user?.isAdmin ?? false,
    image: session?.user?.image ?? null,
  };

  const navServers: NavServerItem[] = (licenses ?? []).map((license) => ({
    serverId: license.id,
    serverName: license.serverName,
    isOnline: serverInfos?.some((info) => info.licenseId === license.id && info.isOnline) ?? false,
    items: buildServerNavItems(license),
  }));

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link href="/dashboard" />}>
              <Image
                src="/brand/wails-logo.png"
                alt=""
                width={32}
                height={32}
                className="aspect-square size-8 object-contain"
              />
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">Wails Panel</span>
                <span className="truncate text-xs text-muted-foreground">Customer area</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={mainNav} />
        <NavMain title="License" items={licenseNav} />
        <NavMain title="Tools" items={toolsNav} />
        <NavMain title="Help" items={helpNav} />
        {user.isAdmin && <NavMain title="Administration" items={adminNav} />}
        <NavServers items={navServers} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  );
}
