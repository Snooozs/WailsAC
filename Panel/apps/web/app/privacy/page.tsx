import type { Metadata } from "next";

import { PageHeader, PageShell } from "@/components/landing/page-kit";
import { PRIVACY_SECTIONS } from "@/lib/privacy-content";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Privacy Policy | Wails Anticheat",
  description: "What data Wails Anticheat processes, why, and how to exercise your rights.",
  path: "/privacy",
});

export default function PublicPrivacyPage() {
  return (
    <PageShell>
      <PageHeader kicker="legal" title="Privacy" accent="Policy." description="What we store, why, and who gets to see it." />
      <div className="in">
        <div className="legal">
          {PRIVACY_SECTIONS.map((section, index) => (
            <section key={section.title} className="lsec">
              <span className="n">{String(index + 1).padStart(2, "0")}</span>
              <div>
                <h2>{section.title.replace(/^\d+\.\s*/, "")}</h2>
                <ul>
                  {section.items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            </section>
          ))}
        </div>
      </div>
    </PageShell>
  );
}
