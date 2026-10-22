import type { Metadata } from "next";

import { PageHeader, PageShell } from "@/components/landing/page-kit";
import { pageMetadata } from "@/lib/seo";
import { TOS_SECTIONS } from "@/lib/tos-content";

export const metadata: Metadata = pageMetadata({
  title: "Terms of Service | Wails Anticheat",
  description: "The terms for using Wails Anticheat, the FiveM anticheat with proof for every ban.",
  path: "/tos",
});

export default function PublicTosPage() {
  return (
    <PageShell>
      <PageHeader kicker="legal" title="Terms of" accent="Service." description="The boring part. Still worth reading before you use it." />
      <div className="in">
        <div className="legal">
          {TOS_SECTIONS.map((section, index) => (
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
