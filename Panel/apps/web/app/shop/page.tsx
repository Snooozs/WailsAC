import type { Metadata } from "next";

import { AccessCard, PageHeader, PageShell } from "@/components/landing/page-kit";

export const metadata: Metadata = {
  title: "Get access | Wails Anticheat",
  description: "Licenses can't be bought right now. Join the Discord to get one.",
};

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
