import { Camera, Database, EyeOff, ShieldCheck } from "lucide-react";

import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SitePageHeader } from "@/components/site-page-header";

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
    <div className="flex min-h-screen flex-col bg-black text-white">
      <PublicNav />
      <main className="flex-1">
        <SitePageHeader
          kicker="transparency"
          title="Security should be"
          accent="explainable."
          description="Wails is designed to detect cheating in a verifiable way without becoming a surveillance black box. This page explains what each protection mechanism is for."
        />

        <section className="mx-auto max-w-6xl px-4 py-16 md:px-6">
          <div className="grid gap-px border border-zinc-800 bg-zinc-800 md:grid-cols-3">
            {PRINCIPLES.map((principle) => (
              <div key={principle.title} className="bg-black p-7">
                <principle.icon className="size-6 text-primary" />
                <h2 className="mt-5 font-display text-[26px] uppercase leading-none">{principle.title}</h2>
                <p className="mt-3 text-[15px] leading-7 text-zinc-400">{principle.description}</p>
              </div>
            ))}
          </div>

          <div className="mt-6 flex gap-4 border border-primary/30 bg-primary/5 p-7">
            <ShieldCheck className="mt-1 size-5 shrink-0 text-primary" aria-hidden="true" />
            <div>
              <h2 className="font-display text-[26px] uppercase leading-none">Evidence, not surveillance</h2>
              <p className="mt-3 max-w-3xl text-[15px] leading-7 text-zinc-400">
                The evidence feature supports later verification of a specific ban. It documents one concrete incident instead of continuously monitoring every player.
              </p>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
