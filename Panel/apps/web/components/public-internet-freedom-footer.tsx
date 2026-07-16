"use client";

import { ExternalLink, Megaphone } from "lucide-react";
import { useSyncExternalStore } from "react";

import { PrivacyToolsBanner } from "@/components/privacy-tools-banner";

const CHAT_CONTROL_RESOURCES = [
  {
    title: "EU Council · July 2026",
    description: "Official position on the temporary detection measure.",
    href: "https://www.consilium.europa.eu/de/press/press-releases/2026/07/02/council-moves-to-reinstate-interim-measure-to-combat-child-sexual-abuse-online/",
  },
  {
    title: "Procedure 2022/0155(COD)",
    description: "European Parliament procedure file and documents.",
    href: "https://oeil.europarl.europa.eu/oeil/en/procedure-file?reference=2022/0155(COD)",
  },
  {
    title: "Council long-term position",
    description: "Official overview of the regulation under negotiation.",
    href: "https://www.consilium.europa.eu/en/press/press-releases/2025/11/26/child-sexual-abuse-council-reaches-position-on-law-protecting-children-from-online-abuse/",
  },
];

function subscribeToDay() {
  return () => {};
}

function getDailyResourceIndex() {
  return Math.floor(Date.now() / 86_400_000) % CHAT_CONTROL_RESOURCES.length;
}

export function PublicInternetFreedomBanner() {
  const resourceIndex = useSyncExternalStore(subscribeToDay, getDailyResourceIndex, () => 0);
  const resource = CHAT_CONTROL_RESOURCES[resourceIndex];

  return (
    <section className="border-b border-zinc-800 bg-zinc-950 text-white">
      <div className="mx-auto flex h-9 max-w-6xl items-center justify-center gap-3 overflow-x-auto whitespace-nowrap px-4 md:px-6">
        <Megaphone className="size-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
        <span className="shrink-0 text-[11px] font-bold tracking-tight">Fight Chat Control. Defend private conversations.</span>
        <span className="hidden text-[10px] text-zinc-500 lg:inline">The long-term regulation is still under negotiation.</span>
        <span className="h-3 w-px shrink-0 bg-zinc-700" aria-hidden="true" />
        <a
          href={resource.href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          aria-label={`${resource.title} – official source in a new tab`}
          title={resource.description}
        >
          EU source: {resource.title}
          <ExternalLink className="size-2.5" aria-hidden="true" />
        </a>
      </div>
      <PrivacyToolsBanner inline />
    </section>
  );
}
