import { PublicNav } from "@/components/public-nav";
import { PRIVACY_SECTIONS } from "@/lib/privacy-content";

export default function PublicPrivacyPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNav />
      <div className="mx-auto max-w-2xl px-4 py-16 md:px-6">
        <h1 className="text-2xl font-bold">Privacy Policy</h1>
        <div className="mt-6 space-y-6 text-sm text-muted-foreground">
          {PRIVACY_SECTIONS.map((section) => (
            <div key={section.title} className="space-y-2">
              <h2 className="font-semibold text-foreground">{section.title}</h2>
              <ul className="list-disc space-y-1 pl-5">
                {section.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
