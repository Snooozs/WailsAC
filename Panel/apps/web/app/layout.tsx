import type { Metadata } from "next";
import { Anton, Inter, JetBrains_Mono } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";

import { Providers } from "@/components/providers";

const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

const anton = Anton({
  variable: "--font-display",
  weight: "400",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Wails Panel",
  description: "Wails Anti-Cheat – Server and license management",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Reading the nonce makes every page render per request. Next applies the proxy's CSP nonce only to
  // dynamic pages, so a statically prerendered page would ship inline scripts the policy blocks.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="de"
      className={`${inter.variable} ${jetbrainsMono.variable} ${anton.variable} dark`}
      suppressHydrationWarning
    >
      <body className="min-h-screen antialiased">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
