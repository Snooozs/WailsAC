import Image from "next/image";
import Link from "next/link";

import { DISCORD_URL, TIKTOK_URL } from "@/lib/site-links";

const LINKS = [
  { href: "/docs", label: "Docs" },
  { href: "/shop", label: "Get access" },
  { href: "/transparency", label: "Transparency" },
  { href: "/tos", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-zinc-800 bg-black">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-6 px-4 py-8 text-sm text-zinc-500 md:px-6">
        <div className="flex items-center gap-3">
          <Image src="/brand/wails-logo.png" alt="" width={22} height={22} className="size-[22px] object-contain" />
          <span>© {new Date().getFullYear()} Wails Anticheat</span>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} className="transition-colors hover:text-white">
              {link.label}
            </Link>
          ))}
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="transition-colors hover:text-white">
            Discord ↗
          </a>
          <a href={TIKTOK_URL} target="_blank" rel="noopener noreferrer" className="transition-colors hover:text-white">
            TikTok ↗
          </a>
        </nav>
      </div>
    </footer>
  );
}
