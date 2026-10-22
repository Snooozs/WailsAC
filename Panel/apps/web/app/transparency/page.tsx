import { Camera, Database, EyeOff, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";

import { PageHeader, PageShell } from "@/components/landing/page-kit";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Transparency | Wails Anticheat",
  description:
    "What each protection mechanism of the Wails FiveM anticheat is for, and what it does not collect from your players.",
  path: "/transparency",
});

const PRINCIPLES = [
  {
    icon: Database,
    title: "Only what protection requires",
    description:
      "Wails processes server, license, and security-related game events so servers can be managed and attacks can be detected.",
  },
  {
    icon: Camera,
    title: "Evidence only for a relevant ban",
    description:
      "A short local ring buffer can be preserved as a video clip and screenshot when a ban occurs. Without a ban, it never becomes a permanently uploaded archive.",
  },
  {
    icon: EyeOff,
    title: "No marketing tracking",
    description:
      "Privacy-tool recommendations contain no affiliate parameters, advertising SDKs, or analytics scripts from ad networks.",
  },
];

export default function TransparencyPage() {
  return (
    <PageShell>
      <PageHeader
        kicker="transparency"
        title="Security should be"
        accent="explainable."
        description="Wails is designed to detect cheating in a verifiable way without becoming a surveillance black box. This page explains what each protection mechanism is for."
      />

      <div className="in tgrid">
        <div className="g3">
          {PRINCIPLES.map((principle) => (
            <div key={principle.title} className="dcard tprin">
              <principle.icon className="lic" />
              <h2>{principle.title}</h2>
              <p>{principle.description}</p>
            </div>
          ))}
        </div>

        <div className="dnote tnote">
          <ShieldCheck className="lic" aria-hidden="true" />
          <div>
            <h2>Evidence, not surveillance</h2>
            <p>
              The evidence feature supports later verification of a specific ban. It documents one concrete incident instead of continuously monitoring every player.
            </p>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
