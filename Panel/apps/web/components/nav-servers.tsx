"use client";

import { ChevronRight, Server as ServerIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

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
      <SidebarGroupLabel>Deine Server</SidebarGroupLabel>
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
  // Controlled, not defaultOpen: this component stays mounted across client-side navigation
  // (it lives in the persistent sidebar), so isServerActive keeps changing on every render —
  // Base UI only reads defaultOpen once and warns if you keep re-passing a new value.
  const [open, setOpen] = useState(isServerActive);

  useEffect(() => {
    if (isServerActive) setOpen(true);
  }, [isServerActive]);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="group/collapsible">
      <SidebarMenuItem>
        <CollapsibleTrigger render={<SidebarMenuButton tooltip={server.serverName} isActive={isServerActive} />}>
          <ServerIcon />
          <span className="truncate">{server.serverName}</span>
          <span
            className={`ml-1 size-1.5 shrink-0 rounded-full ${
              server.isOnline ? "bg-emerald-500" : "bg-muted-foreground/40"
            }`}
          />
          <ChevronRight className="ml-auto transition-transform group-data-[panel-open]/collapsible:rotate-90" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            {server.items.map((item) => (
              <SidebarMenuSubItem key={item.url}>
                <SidebarMenuSubButton render={<Link href={item.url} />} isActive={pathname === item.url}>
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
