import { ArrowRight, Ban, Radar, ShieldCheck, Zap } from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const FEATURES = [
  {
    icon: Radar,
    title: "60+ Detections",
    description: "Von Teleport-Hacks bis Silent-Aim – laufend erweiterte Erkennung, server- und clientseitig validiert.",
  },
  {
    icon: ShieldCheck,
    title: "Anti-Crack gehärtet",
    description: "Stack-Trace-Validierung, Integritätschecks und verschlüsselte Event-Kommunikation gegen Manipulation.",
  },
  {
    icon: Zap,
    title: "Minimaler Overhead",
    description: "Läuft ressourcenschonend neben deinem Framework, ohne spürbaren Einfluss auf die Server-Performance.",
  },
  {
    icon: Ban,
    title: "Zentrales Ban-Management",
    description: "Alle Bans, Beweise und Spieler-Identifier an einem Ort – über beliebig viele Server hinweg.",
  },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen">
      <PublicNav />
      <section className="mx-auto max-w-6xl px-4 py-24 text-center md:px-6">
        <h1 className="text-4xl font-bold tracking-tight md:text-6xl">
          Anticheat für <span className="text-primary">FiveM</span>,
          <br />
          der mithält.
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-muted-foreground">
          Wails schützt deinen FiveM-Server vor Cheatern – zuverlässig, performant und mit einem
          Panel, das dir alles gibt, was du für die Verwaltung brauchst.
        </p>
        <div className="mt-8 flex justify-center gap-3">
          <Button size="lg" className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
            Jetzt starten <ArrowRight className="size-4" />
          </Button>
          <Button size="lg" variant="outline" className="rounded-none" nativeButton={false} render={<Link href="/shop" />}>
            Preise ansehen
          </Button>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 pb-24 md:px-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((feature) => (
            <Card key={feature.title}>
              <CardHeader>
                <feature.icon className="size-6 text-primary" />
                <CardTitle className="text-base">{feature.title}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">{feature.description}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
