import Image from "next/image";
import Link from "next/link";

import { PublicInternetFreedomBanner } from "@/components/public-internet-freedom-footer";
import { Button } from "@/components/ui/button";

const LINKS = [
  { href: "/", label: "Home" },
  { href: "/docs", label: "Docs" },
  { href: "/shop", label: "Pricing" },
  { href: "/transparency", label: "Transparency" },
  { href: "/tos", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
];

export function PublicNav() {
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
            <Button variant="outline" size="sm" className="rounded-none" nativeButton={false} render={<Link href="/login" />}>
              Login
            </Button>
            <Button size="sm" className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
              Register
            </Button>
          </div>
        </div>
      </header>
      <PublicInternetFreedomBanner />
    </>
  );
}
