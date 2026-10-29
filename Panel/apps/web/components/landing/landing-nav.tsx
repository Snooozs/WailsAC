"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";

import { useSession } from "@/lib/auth-client";

import { HOME, type Lang, LANDING_COPY } from "./copy";
import { Ico } from "./icons";

import "./landing.css";

export function LandingNav({ accessHref, lang = "en" }: { accessHref?: string; lang?: Lang }) {
  const text = LANDING_COPY[lang].nav;
  const home = HOME[lang];
  const links = [
    { href: `${home}#clips`, label: text.clips },
    { href: `${home}#faq`, label: text.faq },
    { href: accessHref ?? `${home}#access`, label: text.access },
    { href: "/docs", label: text.docs },
  ];

  const { data: session, isPending } = useSession();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const sync = () => setScrolled(window.scrollY > 24);
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    return () => window.removeEventListener("scroll", sync);
  }, []);

  return (
    <header>
      <nav className={scrolled ? "nav scrolled" : "nav"} aria-label="Main">
        <Link className="brand" href={HOME[lang]}>
          <Image src="/brand/wails-logo-mark.png" alt="" width={26} height={21} priority />
          Wails
        </Link>
        <div className="links">
          {links.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
        </div>
        <div className="acts">
          {isPending ? (
            <div data-testid="public-session-loading" className="btn sm skeleton" aria-hidden="true" />
          ) : session ? (
            <Link className="btn sm" href="/dashboard">
              <Ico name="panel" />
              {text.dashboard}
            </Link>
          ) : (
            <>
              <Link className="btn sm login" href="/login">
                {text.login}
              </Link>
              <Link className="btn sm" href="/register">
                {text.register}
              </Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
