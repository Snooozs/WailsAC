import type { Metadata } from "next";

import { LandingPage } from "@/components/landing/landing-page";
import { LANGUAGE_VERSIONS, pageMetadata, SITE_DESCRIPTION } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Wails Anticheat | FiveM anticheat",
  description: SITE_DESCRIPTION,
  path: "/",
  languages: LANGUAGE_VERSIONS["/"],
  locale: "en_US",
});

export default function Home() {
  return <LandingPage lang="en" />;
}
