import { ArrowRight, Ban, BookOpen, EyeOff, Zap } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { LandingParticleField } from "@/components/landing-particle-field";
import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const FEATURES = [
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

const MULTISTREAM_FEATURES = [
  "Watch up to 16 player streams at the same time",
  "See live FPS and ping for every player",
  "Review playtime, Wails ban history, and player status",
  "Ban or kick directly from the active stream",
];

const BAN_EVIDENCE_FEATURES = [
  "Match a short video clip with the captured screenshot",
  "Review the exact detection, reason, date, and evidence receipt",
  "Keep the relevant ban context together for reliable decisions",
  "Unban directly from the same evidence view",
];

export default function LandingPage() {
  return (
    <div className="relative isolate min-h-screen overflow-hidden bg-black">
      <LandingParticleField />
      <div className="relative z-10 flex min-h-screen flex-col">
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
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button size="lg" className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
            Get started <ArrowRight className="size-4" />
          </Button>
          <Button size="lg" variant="outline" className="rounded-none" nativeButton={false} render={<Link href="/shop" />}>
            View pricing
          </Button>
          <Button size="lg" variant="ghost" className="rounded-none" nativeButton={false} render={<Link href="/docs" />}>
            Read docs <BookOpen className="size-4" />
          </Button>
        </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 pb-24 md:px-6">
        <div className="grid gap-6">
          <div className="landing-showcase-frame">
            <div className="landing-showcase-surface grid lg:grid-cols-[minmax(0,1.45fr)_minmax(320px,0.75fr)]">
              <div className="relative min-h-64 overflow-hidden border-b border-zinc-800 bg-black lg:min-h-[430px] lg:border-b-0 lg:border-r">
                <Image
                  src="/showcase/multistream-live-hq.png"
                  alt="Wails Multistream showing a live FiveM player feed with FPS, ping, player information, and moderation controls"
                  width={1686}
                  height={933}
                  loading="eager"
                  unoptimized
                  sizes="(min-width: 1024px) 720px, 100vw"
                  className="h-full w-full object-cover object-left [image-rendering:auto]"
                />
              </div>

              <div className="flex flex-col justify-center p-6 sm:p-8 lg:p-10">
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-primary">
                  Live multistream
                </p>
                <h2 className="mt-3 text-2xl font-black tracking-tight sm:text-3xl">
                  See the full picture while it unfolds.
                </h2>
                <p className="mt-4 text-sm leading-6 text-zinc-400">
                  Keep live player feeds, essential connection data, and moderation actions together in one responsive view.
                </p>

                <ul className="mt-6 space-y-3">
                  {MULTISTREAM_FEATURES.map((feature) => (
                    <li key={feature} className="flex items-start gap-3 text-sm text-zinc-300">
                      <span className="mt-1.5 size-1.5 shrink-0 bg-primary" aria-hidden="true" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-8 flex flex-wrap gap-3">
                  <Button className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
                    Get started <ArrowRight className="size-4" />
                  </Button>
                  <Button
                    variant="outline"
                    className="rounded-none border-zinc-700 bg-transparent text-white"
                    nativeButton={false}
                    render={<Link href="/shop" />}
                  >
                    View pricing
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <div className="landing-showcase-frame landing-showcase-frame-delayed">
            <div className="landing-showcase-surface grid lg:grid-cols-[minmax(320px,1fr)_320px]">
              <div className="flex flex-col justify-center p-6 sm:p-8">
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-primary">
                  Ban evidence
                </p>
                <h2 className="mt-3 text-2xl font-black tracking-tight sm:text-3xl">
                  Every ban comes with context.
                </h2>
                <p className="mt-4 max-w-2xl text-sm leading-6 text-zinc-400">
                  Open a complete automated ban receipt and review the exact evidence behind a detection before taking the next action.
                </p>

                <ul className="mt-6 grid gap-x-6 gap-y-3 sm:grid-cols-2">
                  {BAN_EVIDENCE_FEATURES.map((feature) => (
                    <li key={feature} className="flex items-start gap-3 text-sm text-zinc-300">
                      <span className="mt-1.5 size-1.5 shrink-0 bg-primary" aria-hidden="true" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-8 flex flex-wrap gap-3">
                  <Button className="rounded-none" nativeButton={false} render={<Link href="/register" />}>
                    Get started <ArrowRight className="size-4" />
                  </Button>
                  <Button
                    variant="outline"
                    className="rounded-none border-zinc-700 bg-transparent text-white"
                    nativeButton={false}
                    render={<Link href="/transparency" />}
                  >
                    How evidence works
                  </Button>
                </div>
              </div>

              <div className="relative h-[520px] overflow-hidden border-t border-zinc-800 bg-black sm:h-[560px] lg:border-l lg:border-t-0">
                <Image
                  src="/showcase/ban-evidence-review-hq.png"
                  alt="Wails automated ban receipt with the detection reason, video evidence, screenshot, and unban action"
                  fill
                  unoptimized
                  sizes="(min-width: 1024px) 320px, 100vw"
                  className="object-cover object-[center_58%] [image-rendering:auto]"
                />
              </div>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {FEATURES.map((feature) => (
              <Card key={feature.title} className="h-full">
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
    </div>
  );
}
