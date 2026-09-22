"use client";

import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

export type NavMainItem = {
  title: string;
  url: string;
  icon: LucideIcon;
  exact?: boolean;
};

export function NavMain({ items, title }: { items: NavMainItem[]; title?: string }) {
  const pathname = usePathname();

  return (
    <SidebarGroup>
      {title && <SidebarGroupLabel>{title}</SidebarGroupLabel>}
      <SidebarMenu>
        {items.map((item) => {
          const isActive = item.exact ? pathname === item.url : pathname === item.url;
          return (
            <SidebarMenuItem key={item.url}>
              <SidebarMenuButton
                // The sidebar keeps ~17 of these links visible at once across every dashboard
                // page. Next's default Link prefetch fires for each one the moment it's in the
                // viewport, which on this page turned into 100+ requests for routes nobody
                // clicked and froze the tab. prefetch={false} still prefetches on hover, so a
                // deliberate click stays fast - it just stops firing for links nobody's about to
                // use. The single "go home" logo link in app-sidebar.tsx keeps the default.
                render={<Link href={item.url} prefetch={false} />}
                tooltip={item.title}
                isActive={isActive}
              >
                <item.icon />
                <span>{item.title}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
