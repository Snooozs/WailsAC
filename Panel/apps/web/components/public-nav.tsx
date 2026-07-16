import Link from "next/link";

import { ModeToggle } from "@/components/mode-toggle";
import { PublicInternetFreedomBanner } from "@/components/public-internet-freedom-footer";
import { Button } from "@/components/ui/button";

const LINKS = [
  { href: "/", label: "Start" },
  { href: "/cheaters", label: "Hall of Shame" },
  { href: "/shop", label: "Preise" },
  { href: "/transparency", label: "Transparenz" },
  { href: "/tos", label: "AGB" },
];

export function PublicNav() {
  return (
    <>
      <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 md:px-6">
          <Link href="/" className="flex items-center gap-2 font-bold">
            <div className="flex size-7 items-center justify-center bg-primary text-primary-foreground">W</div>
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
            <ModeToggle />
            <Button variant="outline" size="sm" className="rounded-none" nativeButton={false} render={<Link href="/login" />}>
              Login
            </Button>
            <Button size="sm" className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
              Registrieren
            </Button>
          </div>
        </div>
      </header>
      <PublicInternetFreedomBanner />
    </>
  );
}
