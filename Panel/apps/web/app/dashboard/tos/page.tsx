import { PageHeader } from "@/components/page-header";
import { TOS_SECTIONS } from "@/lib/tos-content";

export default function TosPage() {
  return (
    <div className="flex-1 p-4 md:p-6">
      <PageHeader title="Nutzungsbedingungen" />
      <div className="mt-6 max-w-2xl space-y-6 text-sm text-muted-foreground">
        {TOS_SECTIONS.map((section) => (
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
  );
}
