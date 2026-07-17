import { Camera, Database, EyeOff, ShieldCheck } from "lucide-react";

import { PublicNav } from "@/components/public-nav";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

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
    <div className="min-h-screen">
      <PublicNav />
      <main>
        <section className="mx-auto max-w-4xl px-4 py-20 text-center md:px-6">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Transparency, not theatre</p>
          <h1 className="mt-3 text-4xl font-black tracking-tight md:text-5xl">Security should be explainable.</h1>
          <p className="mx-auto mt-5 max-w-2xl text-sm leading-6 text-muted-foreground">
            Wails is designed to detect cheating in a verifiable way without becoming a surveillance black box. This page explains what each protection mechanism is for.
          </p>
        </section>

        <section className="border-y bg-muted/20">
          <div className="mx-auto grid max-w-6xl gap-4 px-4 py-12 md:grid-cols-3 md:px-6">
            {PRINCIPLES.map((principle) => (
              <Card key={principle.title}>
                <CardHeader>
                  <principle.icon className="size-6 text-primary" />
                  <CardTitle className="text-base">{principle.title}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm leading-6 text-muted-foreground">{principle.description}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-4xl px-4 py-16 md:px-6">
          <div className="flex gap-3">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
            <div>
              <h2 className="font-bold">Evidence, not surveillance</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                The evidence feature supports later verification of a specific ban. It documents one concrete incident instead of continuously monitoring every player.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
