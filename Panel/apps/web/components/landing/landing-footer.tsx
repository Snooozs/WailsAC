import Image from "next/image";
import Link from "next/link";

import { DISCORD_URL, TIKTOK_URL } from "@/lib/site-links";

const LINKS = [
  { href: "/docs", label: "Docs" },
  { href: "/#access", label: "Get access" },
  { href: "/transparency", label: "Transparency" },
  { href: "/tos", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
];

export function LandingFooter() {
  return (
    <footer>
      <div className="in">
        <div className="l">
          <Image src="/brand/wails-logo-mark.png" alt="" width={22} height={18} />
          <span>© {new Date().getFullYear()} Wails Anticheat</span>
        </div>
        <nav aria-label="Footer">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
            Discord
          </a>
          <a href={TIKTOK_URL} target="_blank" rel="noopener noreferrer">
            TikTok
          </a>
        </nav>
      </div>
    </footer>
  );
}
