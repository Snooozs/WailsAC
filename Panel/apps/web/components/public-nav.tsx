"use client";

import { LayoutDashboard } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { PublicInternetFreedomBanner } from "@/components/public-internet-freedom-footer";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth-client";

const LINKS = [
  { href: "/", label: "Home" },
  { href: "/docs", label: "Docs" },
  { href: "/shop", label: "Pricing" },
  { href: "/transparency", label: "Transparency" },
  { href: "/tos", label: "Terms" },
];

export function PublicNav() {
  const { data: session, isPending } = useSession();

  return (
    <>
      <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 md:px-6">
          <Link href="/" className="flex items-center gap-2 font-bold">
            <Image src="/brand/wails-logo.png" alt="" width={28} height={28} className="size-7 object-contain" />
            Wails Anticheat
          </Link>
          <nav className="hidden items-center gap-6 text-sm text-muted-foreground md:flex">
            {LINKS.map((link) => (
              <Link key={link.href} href={link.href} className="hover:text-foreground">
                {link.label}
              </Link>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            {isPending ? (
              <div data-testid="public-session-loading" className="h-8 w-28 border bg-muted/40" aria-hidden="true" />
            ) : session ? (
              <Button size="sm" className="rounded-none" nativeButton={false} render={<Link href="/dashboard" />}>
                <LayoutDashboard className="size-4" /> Dashboard
              </Button>
            ) : (
              <>
                <Button variant="outline" size="sm" className="rounded-none" nativeButton={false} render={<Link href="/login" />}>
                  Login
                </Button>
                <Button size="sm" className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
                  Register
                </Button>
              </>
            )}
          </div>
        </div>
      </header>
      <PublicInternetFreedomBanner />
    </>
  );
}
