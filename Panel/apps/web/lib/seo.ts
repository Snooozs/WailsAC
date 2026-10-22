import type { Metadata } from "next";

import { DISCORD_URL, TIKTOK_URL } from "@/lib/site-links";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://wailsac.eu").replace(/\/+$/, "");
export const SITE_NAME = "Wails Anticheat";
export const SITE_DESCRIPTION =
  "Wails catches cheaters on your FiveM server, keeps a clip and a screenshot of every automated ban and lets you watch 16 players live.";
export const SITE_IMAGE = { url: "/brand/wails-logo-banner.png", width: 2000, height: 2000, alt: "Wails Anticheat logo" };

/** Pages a search engine should list. Everything behind the dashboard login is deliberately absent. */
export const INDEXABLE_PATHS = ["/", "/docs", "/transparency", "/privacy", "/tos"] as const;

/** Title, description, canonical address and the sharing previews for one public page, so every page
 * says the same thing to a search engine and to a chat preview. */
export function pageMetadata(page: { title: string; description: string; path: string }): Metadata {
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      title: page.title,
      description: page.description,
      url: page.path,
      images: [SITE_IMAGE],
    },
    twitter: {
      card: "summary",
      title: page.title,
      description: page.description,
      images: [SITE_IMAGE.url],
    },
  };
}

export function organizationJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: SITE_URL,
    logo: `${SITE_URL}/brand/wails-logo.png`,
    sameAs: [TIKTOK_URL, DISCORD_URL],
  };
}

export function softwareJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    url: SITE_URL,
    description: SITE_DESCRIPTION,
    applicationCategory: "SecurityApplication",
    operatingSystem: "FiveM (Windows, Linux)",
    image: `${SITE_URL}${SITE_IMAGE.url}`,
    publisher: { "@type": "Organization", name: SITE_NAME, url: SITE_URL },
  };
}

/** JSON for an inline `application/ld+json` block. `<` is escaped so no value can close the script tag. */
export function jsonLdText(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}
