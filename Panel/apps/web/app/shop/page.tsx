import type { Metadata } from "next";

import { PlanGrid } from "@/components/plan-grid";
import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SitePageHeader } from "@/components/site-page-header";

export const metadata: Metadata = {
  title: "Pricing | Wails Anticheat",
  description: "Every Wails plan includes every detection. Pick 1 month, 3 months or lifetime.",
};

export default function PublicShopPage() {
  return (
    <div className="flex min-h-screen flex-col bg-black text-white">
      <PublicNav />
      <main className="flex-1">
        <SitePageHeader
          kicker="pricing"
          title="Every detection."
          accent="Every plan."
          description="No “premium detections”. You just pick how long you want your server protected."
        />
        <section className="mx-auto max-w-6xl px-4 pb-24 pt-4 md:px-6">
          <PlanGrid />
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
