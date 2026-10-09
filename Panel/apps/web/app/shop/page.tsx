import type { Metadata } from "next";

import { PlanGrid } from "@/components/plan-grid";
import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SitePageHeader } from "@/components/site-page-header";

export const metadata: Metadata = {
  title: "Get access | Wails Anticheat",
  description: "Licenses can't be bought right now. Join the Discord to get one.",
};

export default function PublicShopPage() {
  return (
    <div className="flex min-h-screen flex-col bg-black text-white">
      <PublicNav />
      <main className="flex-1">
        <SitePageHeader
          kicker="access"
          title="Every detection."
          accent="Every server."
          description="No “premium detections”. Everything is included."
        />
        <section className="mx-auto max-w-6xl px-4 pb-24 pt-4 md:px-6">
          <PlanGrid />
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
