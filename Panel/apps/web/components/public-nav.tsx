"use client";

import { LayoutDashboard } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth-client";

const LINKS = [
  { href: "/#clips", label: "Clips" },
  { href: "/#detections", label: "Detections" },
  { href: "/docs", label: "Docs" },
  { href: "/shop", label: "Get access" },
  { href: "/#faq", label: "FAQ" },
];

export function PublicNav() {
  const { data: session, isPending } = useSession();

  return (
    <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-black/80 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-6 px-4 md:px-6">
        <Link href="/" className="flex items-center gap-2.5 font-display text-[22px] leading-none tracking-wide">
          <Image src="/brand/wails-logo.png" alt="" width={30} height={30} className="size-[30px] object-contain" />
          WAILS <span className="text-primary">AC</span>
        </Link>
        <nav className="hidden items-center gap-6 text-sm font-semibold text-zinc-400 md:flex">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} className="transition-colors hover:text-white">
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          {isPending ? (
            <div data-testid="public-session-loading" className="h-9 w-32 border border-zinc-800 bg-zinc-900/60" aria-hidden="true" />
          ) : session ? (
            <Button className="h-9 rounded-none px-4" nativeButton={false} render={<Link href="/dashboard" />}>
              <LayoutDashboard className="size-4" /> Dashboard
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                className="h-9 rounded-none px-3 text-zinc-300"
                nativeButton={false}
                render={<Link href="/login" />}
              >
                Login
              </Button>
              <Button
                className="h-9 rounded-none px-4 font-display text-base uppercase tracking-wide"
                nativeButton={false}
                render={<Link href="/register" />}
              >
                Register
              </Button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
