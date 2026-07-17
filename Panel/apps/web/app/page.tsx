import { ArrowRight, Ban, EyeOff, Radar, ShieldCheck, Zap } from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const FEATURES = [
  {
    icon: Radar,
    title: "60+ Detections",
    description: "From teleport hacks to silent aim — continuously expanded detection, validated on both server and client.",
  },
  {
    icon: ShieldCheck,
    title: "Hardened against tampering",
    description: "Stack-trace validation, integrity checks, and encrypted event communication to resist manipulation.",
  },
  {
    icon: Zap,
    title: "Minimal overhead",
    description: "Runs efficiently alongside your framework without a noticeable impact on server performance.",
  },
  {
    icon: Ban,
    title: "Centralized ban management",
    description: "All bans, evidence, and player identifiers in one place — across any number of servers.",
  },
];

export default function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNav />
      <section className="mx-auto max-w-6xl px-4 py-24 text-center md:px-6">
        <p className="mx-auto mb-5 w-fit border border-zinc-700 bg-zinc-950 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-300">
          Privacy by default · no ads · no trackers
        </p>
        <h1 className="text-4xl font-bold tracking-tight md:text-6xl">
          Anticheat for <span className="text-primary">FiveM</span>,
          <br />
          built to keep up.
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-muted-foreground">
          Wails protects your FiveM server from cheaters — reliably, efficiently, and with a
          dashboard that gives you everything you need to stay in control.
        </p>
        <div className="mt-8 flex justify-center gap-3">
          <Button size="lg" className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
            Get started <ArrowRight className="size-4" />
          </Button>
          <Button size="lg" variant="outline" className="rounded-none" nativeButton={false} render={<Link href="/shop" />}>
            View pricing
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

      <section className="border-y border-zinc-800 bg-zinc-950 text-white">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-16 md:grid-cols-2 md:px-6">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Privacy manifesto</p>
            <h2 className="mt-3 text-3xl font-black tracking-tight">Security needs proof, not mass surveillance.</h2>
            <div className="mt-6 space-y-3 text-sm leading-6 text-zinc-400">
              <p>Privacy is a right, not a premium feature.</p>
              <p>Security must be verifiable, not invasive.</p>
              <p>Evidence should prove a ban — not track everyone.</p>
            </div>
            <Button variant="outline" className="mt-7 rounded-none border-zinc-700 bg-transparent text-white" nativeButton={false} render={<Link href="/transparency" />}>
              Our transparency <ArrowRight className="size-4" />
            </Button>
          </div>

          <Card className="border-zinc-800 bg-black text-white">
            <CardHeader>
              <EyeOff className="size-6 text-zinc-300" />
              <CardTitle className="text-base text-white">Evidence, not surveillance</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm leading-6 text-zinc-400">
              <p>For a relevant ban, Wails can preserve a short video clip and screenshot as evidence.</p>
              <p>The recording remains a short local ring buffer and is never permanently uploaded or used as marketing data.</p>
              <p className="text-zinc-300">This makes a ban verifiable without permanently monitoring every player.</p>
            </CardContent>
          </Card>
        </div>
      </section>
    </div>
  );
}
