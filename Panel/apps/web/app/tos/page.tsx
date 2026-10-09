import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SitePageHeader } from "@/components/site-page-header";
import { TOS_SECTIONS } from "@/lib/tos-content";

export default function PublicTosPage() {
  return (
    <div className="flex min-h-screen flex-col bg-black text-white">
      <PublicNav />
      <main className="flex-1">
        <SitePageHeader kicker="legal" title="Terms of" accent="Service." description="The boring part. Still worth reading before you use it." />
        <section className="mx-auto max-w-3xl px-4 py-16 md:px-6">
          <div className="space-y-10">
            {TOS_SECTIONS.map((section, index) => (
              <div key={section.title} className="grid gap-3 sm:grid-cols-[48px_minmax(0,1fr)]">
                <span className="font-mono text-xs font-bold text-primary">{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <h2 className="font-display text-2xl uppercase leading-tight tracking-wide">{section.title}</h2>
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
