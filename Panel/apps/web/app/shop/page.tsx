import type { Metadata } from "next";

import { AccessCard, PageHeader, PageShell, Pricing } from "@/components/landing/page-kit";
import { pageMetadata } from "@/lib/seo";
import { trialActive } from "@/lib/trial";

export function generateMetadata(): Metadata {
  return pageMetadata({
    title: "Get access | Wails Anticheat",
    description: trialActive()
      ? "Wails Anticheat is free for every server during the beta, until 31 December. Get a trial key on the Discord."
      : "Wails Anticheat licenses can't be bought right now. Join the Discord to get one.",
    path: "/shop",
  });
}

export default function PublicShopPage() {
  const trial = trialActive();
  return (
    <PageShell>
      <PageHeader
        kicker="access"
        title="Every detection."
        accent="Every server."
        description="No “premium detections”. Everything is included."
      />
      <div className="in shopwrap">
        <AccessCard trial={trial} />
        {trial && <Pricing />}
      </div>
    </PageShell>
  );
}
