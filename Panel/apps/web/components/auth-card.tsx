import Image from "next/image";
import Link from "next/link";

import { geist, geistMono } from "@/components/landing/fonts";
import { ParticleField } from "@/components/landing/particle-field";

import "@/components/landing/landing.css";

export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className={`lp lp-auth ${geist.variable} ${geistMono.variable}`}>
      <ParticleField />
      <div className="auth">
        <Link className="brand" href="/">
          <Image src="/brand/wails-logo-mark.png" alt="" width={30} height={24} priority />
          Wails
        </Link>
        <div className="acard">
          <h1>{title}</h1>
          {description && <p className="d">{description}</p>}
          <div className="abody">{children}</div>
        </div>
        {footer && <div className="afoot">{footer}</div>}
      </div>
    </div>
  );
}
