"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";

import { useSession } from "@/lib/auth-client";

import { Ico } from "./icons";

import "./landing.css";

export function LandingNav({ accessHref = "/#access" }: { accessHref?: string }) {
  const links = [
    { href: "/#clips", label: "Clips" },
    { href: "/#faq", label: "FAQ" },
    { href: accessHref, label: "Get access" },
    { href: "/docs", label: "Docs" },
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
        <Link className="brand" href="/">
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
              Dashboard
            </Link>
          ) : (
            <>
              <Link className="btn sm login" href="/login">
                Log in
              </Link>
              <Link className="btn sm" href="/register">
                Register
              </Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
