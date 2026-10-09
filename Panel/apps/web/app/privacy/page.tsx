import type { Metadata } from "next";

import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SitePageHeader } from "@/components/site-page-header";
import { PRIVACY_SECTIONS } from "@/lib/privacy-content";

export const metadata: Metadata = {
  title: "Privacy Policy | Wails Anticheat",
  description: "What data Wails Anticheat processes, why, and how to exercise your rights.",
};

export default function PublicPrivacyPage() {
  return (
    <div className="flex min-h-screen flex-col bg-black text-white">
      <PublicNav />
      <main className="flex-1">
        <SitePageHeader kicker="legal" title="Privacy" accent="Policy." description="What we store, why, and who gets to see it." />
        <section className="mx-auto max-w-3xl px-4 py-16 md:px-6">
          <div className="space-y-10">
            {PRIVACY_SECTIONS.map((section, index) => (
              <div key={section.title} className="grid gap-3 sm:grid-cols-[48px_minmax(0,1fr)]">
                <span className="font-mono text-xs font-bold text-primary">{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <h2 className="font-display text-2xl uppercase leading-tight tracking-wide">{section.title.replace(/^\d+\.\s*/, "")}</h2>
                  <ul className="mt-3 list-disc space-y-2 pl-5 text-[15px] leading-7 text-zinc-400 marker:text-primary">
                    {section.items.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
