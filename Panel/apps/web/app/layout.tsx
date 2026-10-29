import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";

import { Providers } from "@/components/providers";
import { SITE_IMAGE, SITE_NAME, SITE_URL } from "@/lib/seo";

const geist = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Wails Panel",
  description: "Wails Anti-Cheat – Server and license management",
  applicationName: SITE_NAME,
  openGraph: { type: "website", siteName: SITE_NAME, images: [SITE_IMAGE] },
  twitter: { card: "summary", images: [SITE_IMAGE.url] },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Reading the nonce makes every page render per request. Next applies the proxy's CSP nonce only to
  // dynamic pages, so a statically prerendered page would ship inline scripts the policy blocks.
  const requestHeaders = await headers();
  const nonce = requestHeaders.get("x-nonce") ?? undefined;
  const lang = requestHeaders.get("x-lang") === "de" ? "de" : "en";
  return (
    <html
      lang={lang}
      className={`${geist.variable} ${geistMono.variable} dark`}
      suppressHydrationWarning
    >
      <body className="min-h-screen antialiased">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
