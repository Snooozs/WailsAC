import Image from "next/image";
import Link from "next/link";

import { DISCORD_URL, TIKTOK_URL } from "@/lib/site-links";

import { HOME, type Lang, LANDING_COPY } from "./copy";

import "./landing.css";

export function LandingFooter({ accessHref, lang = "en" }: { accessHref?: string; lang?: Lang }) {
  const text = LANDING_COPY[lang].footer;
  const links = [
    { href: "/docs", label: text.docs },
    { href: accessHref ?? `${HOME[lang]}#access`, label: text.access },
    { href: "/transparency", label: text.transparency },
    { href: "/tos", label: text.terms },
    { href: "/privacy", label: text.privacy },
  ];

  return (
    <footer>
      <div className="in">
        <div className="l">
          <Image src="/brand/wails-logo-mark.png" alt="" width={22} height={18} />
          <span>© {new Date().getFullYear()} Wails Anticheat</span>
        </div>
        <nav aria-label="Footer">
          {links.map((link) => (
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
          <Link href={text.other.href} hrefLang={text.other.href === "/" ? "en" : "de"}>
            {text.other.label}
          </Link>
        </nav>
      </div>
    </footer>
  );
}
