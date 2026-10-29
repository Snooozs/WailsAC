import type { Metadata } from "next";

import { LandingPage } from "@/components/landing/landing-page";
import { LANGUAGE_VERSIONS, pageMetadata, SITE_DESCRIPTION_DE } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Wails Anticheat | FiveM Anticheat auf Deutsch",
  description: SITE_DESCRIPTION_DE,
  path: "/de",
  languages: LANGUAGE_VERSIONS["/"],
  locale: "de_DE",
});

export default function HomeDe() {
  return <LandingPage lang="de" />;
}
