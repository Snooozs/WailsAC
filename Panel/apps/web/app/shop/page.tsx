import type { Metadata } from "next";

import { AccessCard, PageHeader, PageShell } from "@/components/landing/page-kit";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Get access | Wails Anticheat",
  description: "Wails Anticheat licenses can't be bought right now. Join the Discord to get one.",
  path: "/shop",
});

export default function PublicShopPage() {
  return (
    <PageShell>
      <PageHeader
        kicker="access"
        title="Every detection."
        accent="Every server."
        description="No “premium detections”. Everything is included."
      />
      <div className="in shopwrap">
        <AccessCard />
      </div>
    </PageShell>
  );
}
