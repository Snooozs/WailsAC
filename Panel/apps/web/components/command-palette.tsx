"use client";

import {
  Ban,
  Gift,
  LayoutDashboard,
  MessageSquare,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Ticket,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { useLicenses } from "@/lib/queries";

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { data: licenses } = useLicenses();

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  function go(url: string) {
    setOpen(false);
    router.push(url);
  }

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Quick search" description="Navigate the dashboard">
      <CommandInput placeholder="Search for a page, server, or action…" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Navigation">
          <CommandItem onSelect={() => go("/dashboard")}>
            <LayoutDashboard /> Dashboard
          </CommandItem>
          <CommandItem onSelect={() => go("/cheaters")}>
            <ShieldAlert /> Hall of Shame
          </CommandItem>
          <CommandItem onSelect={() => go("/dashboard/tickets")}>
            <Ticket /> Support tickets
          </CommandItem>
          <CommandItem onSelect={() => go("/dashboard/chat")}>
            <MessageSquare /> Chat
          </CommandItem>
          <CommandItem onSelect={() => go("/dashboard/redeem")}>
            <Gift /> Redeem key
          </CommandItem>
          <CommandItem onSelect={() => go("/dashboard/shop")}>
            <ShoppingCart /> Shop
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Admin">
          <CommandItem onSelect={() => go("/dashboard/admin/users")}>
            <Users /> User management
          </CommandItem>
          <CommandItem onSelect={() => go("/dashboard/admin/licenses")}>
            <Search /> License search
          </CommandItem>
        </CommandGroup>
        {licenses && licenses.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Your servers">
              {licenses.map((license) => (
                <CommandItem key={license.id} onSelect={() => go(`/dashboard/server/${license.id}`)}>
                  <Server /> {license.serverName}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading="Server shortcuts">
              {licenses.slice(0, 3).map((license) => (
                <CommandItem
                  key={`${license.id}-bans`}
                  onSelect={() => go(`/dashboard/server/${license.id}/bans`)}
                >
                  <Ban /> Bans – {license.serverName}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        <CommandSeparator />
        <CommandGroup heading="Account">
          <CommandItem onSelect={() => go("/dashboard/account")}>
            <Settings /> Account settings
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
