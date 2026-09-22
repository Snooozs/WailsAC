"use client";

import { ChevronRight, Server as ServerIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";

export type NavServerItem = {
  serverId: string;
  serverName: string;
  isOnline: boolean;
  items: { title: string; url: string; icon: LucideIcon }[];
};

export function NavServers({ items }: { items: NavServerItem[] }) {
  const pathname = usePathname();

  if (items.length === 0) return null;

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Your servers</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((server) => {
          const isServerActive = pathname.startsWith(`/dashboard/server/${server.serverId}`);
          return (
            <NavServerCollapsible key={server.serverId} server={server} isServerActive={isServerActive} pathname={pathname} />
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function NavServerCollapsible({
  server,
  isServerActive,
  pathname,
}: {
  server: NavServerItem;
  isServerActive: boolean;
  pathname: string;
}) {
  // Keep the active server open automatically, but remember an explicit close for the current
  // route so the user can still collapse it while viewing one of its pages.
  const [open, setOpen] = useState(false);
  const [closedActivePath, setClosedActivePath] = useState<string | null>(null);
  const isOpen = open || (isServerActive && closedActivePath !== pathname);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      setClosedActivePath(null);
    } else if (isServerActive) {
      setClosedActivePath(pathname);
    }
  }

  return (
    <Collapsible open={isOpen} onOpenChange={handleOpenChange} className="group/collapsible">
      <SidebarMenuItem>
        <CollapsibleTrigger render={<SidebarMenuButton tooltip={server.serverName} isActive={isServerActive} />}>
          <ServerIcon />
          <span className="truncate">{server.serverName}</span>
          <span
            aria-label={server.isOnline ? "Online" : "Offline"}
            className={`ml-1 size-1.5 shrink-0 rounded-full ${
              server.isOnline ? "bg-emerald-500" : "bg-red-500"
            }`}
          />
          <ChevronRight
            className={`ml-auto transition-transform ${isOpen ? "rotate-90" : ""}`}
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            {server.items.map((item) => (
              <SidebarMenuSubItem key={item.url}>
                {/* Same reasoning as nav-main.tsx: up to 10 of these become visible at once when
                    a server section is open, and the sidebar persists across every dashboard
                    page. */}
                <SidebarMenuSubButton render={<Link href={item.url} prefetch={false} />} isActive={pathname === item.url}>
                  <item.icon />
                  <span>{item.title}</span>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}
