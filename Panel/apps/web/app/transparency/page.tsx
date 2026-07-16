import { Camera, Database, EyeOff, ShieldCheck } from "lucide-react";

import { PublicNav } from "@/components/public-nav";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const PRINCIPLES = [
  {
    icon: Database,
    title: "Nur, was fuer den Schutz gebraucht wird",
    description:
      "Wails verarbeitet Server-, Lizenz- und sicherheitsrelevante Spielereignisse, damit der Server verwaltet und Angriffe erkannt werden koennen.",
  },
  {
    icon: Camera,
    title: "Beweise nur bei einem relevanten Ban",
    description:
      "Ein kurzer lokaler Ringpuffer kann bei einem Ban als Videoausschnitt und Screenshot gesichert werden. Ohne Ban wird daraus kein dauerhaft hochgeladenes Archiv.",
  },
  {
    icon: EyeOff,
    title: "Kein Marketing-Tracking",
    description:
      "Die Empfehlungen fuer Privacy-Tools enthalten keine Affiliate-Parameter, Werbe-SDKs oder Analytics-Skripte von Werbenetzwerken.",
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
            Wails soll Cheating nachvollziehbar erkennen, ohne daraus eine Blackbox fuer Ueberwachung zu machen. Hier steht klar, welche Schutzmechanismen wofuer gedacht sind.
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
                Die Evidenzfunktion dient der spaeteren manuellen Pruefung eines Bans. Sie soll einen konkreten Vorfall dokumentieren, nicht das Verhalten aller Spieler dauerhaft beobachten.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
