import type { Metadata } from "next";
import Image, { type StaticImageData } from "next/image";
import Link from "next/link";

import banEvidenceShot from "@/public/showcase/ban-evidence-review-hq.png";
import multistreamShot from "@/public/showcase/multistream-live-hq.png";
import clip7690454272542068000 from "@/public/showcase/tiktok/7690454272542068000.jpg";
import clip7690584015383907617 from "@/public/showcase/tiktok/7690584015383907617.jpg";
import clip7690910206967958816 from "@/public/showcase/tiktok/7690910206967958816.jpg";
import clip7690955279386676513 from "@/public/showcase/tiktok/7690955279386676513.jpg";
import clip7691022101712588065 from "@/public/showcase/tiktok/7691022101712588065.jpg";
import clip7691250997271743776 from "@/public/showcase/tiktok/7691250997271743776.jpg";
import clip7691389910464433440 from "@/public/showcase/tiktok/7691389910464433440.jpg";
import clip7691669664291687712 from "@/public/showcase/tiktok/7691669664291687712.jpg";
import clip7691787502323076385 from "@/public/showcase/tiktok/7691787502323076385.jpg";
import clip7691992188430912801 from "@/public/showcase/tiktok/7691992188430912801.jpg";
import { CopyCodeBlock } from "@/components/copy-code-block";
import { PlanGrid } from "@/components/plan-grid";
import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SiteTicker } from "@/components/site-ticker";
import { Button } from "@/components/ui/button";
import { DISCORD_URL, TIKTOK_URL, tiktokVideoUrl } from "@/lib/site-links";

export const metadata: Metadata = {
  title: "Wails Anticheat | FiveM anticheat",
  description:
    "Wails catches cheaters on your FiveM server, keeps a clip of every automated ban and lets you watch 16 players live.",
};

// View counts are a snapshot from the TikTok profile, not live numbers.
const CLIPS = [
  { id: "7691022101712588065", title: "6 cheats, 1 ban log", views: 9177 },
  { id: "7690955279386676513", title: "Streamer vs cheater", views: 1714 },
  { id: "7691250997271743776", title: "“I did nothing” (he did)", views: 1313 },
  { id: "7690584015383907617", title: "Caught mid-rampage", views: 1042 },
  { id: "7691669664291687712", title: "Your worst cheater story?", views: 1029 },
  { id: "7690910206967958816", title: "Admin banned?! 💀", views: 934 },
  { id: "7691389910464433440", title: "New account. Same ban.", views: 884 },
  { id: "7691787502323076385", title: "Best cheater never gets in", views: 847 },
  { id: "7690454272542068000", title: "16 players, 1 screen", views: 541 },
  { id: "7691992188430912801", title: "Receipts for every ban", views: 366 },
];

const TOTAL_VIEWS = CLIPS.reduce((sum, clip) => sum + clip.views, 0);

// Static imports give the optimizer a content-hashed source, so the resized WebP is served as
// immutable instead of re-validating every few hours.
const CLIP_THUMBNAILS: Record<string, StaticImageData> = {
  "7690454272542068000": clip7690454272542068000,
  "7690584015383907617": clip7690584015383907617,
  "7690910206967958816": clip7690910206967958816,
  "7690955279386676513": clip7690955279386676513,
  "7691022101712588065": clip7691022101712588065,
  "7691250997271743776": clip7691250997271743776,
  "7691389910464433440": clip7691389910464433440,
  "7691669664291687712": clip7691669664291687712,
  "7691787502323076385": clip7691787502323076385,
  "7691992188430912801": clip7691992188430912801,
};

const SCREENSHOT_QUALITY = 85;

// Categories mirror discord-bot/src/support-knowledge.js: category level only, no internals.
const DETECTIONS = [
  { title: "Flying around", items: ["teleport", "noclip", "speed hacks", "super jump", "freecam", "invisible"] },
  { title: "Can't die", items: ["god mode", "health refill", "stamina", "vehicle god mode"] },
  { title: "Aim assist (illegal)", items: ["aimbot", "no recoil", "infinite ammo", "damage boost", "weapon spawning"] },
  { title: "Spawning stuff", items: ["vehicles", "peds", "objects", "explosions", "particles", "blacklists"] },
  { title: "Menus & executors", items: ["cheat menus", "executors", "resource injection", "ped model swaps"] },
  { title: "Breaking the server", items: ["event exploits", "crash payloads", "backdoors", "vehicle mods"] },
  { title: "Sketchy joins", items: ["VPNs", "VAC-banned Steam", "fresh Discord accounts", "duplicate connections"] },
];

const SERVER_CFG = `add_ace resource.Wails command allow
add_unsafe_child_process_permission "Wails"
add_unsafe_worker_permission "Wails"

ensure Wails`;

const STEPS = [
  { title: "Grab a license", body: "Redeem it in the panel and add your server IP." },
  { title: "Drop it in", body: <>Unzip it as <InlineCode>resources/Wails</InlineCode>.</> },
  { title: "Paste 3 lines", body: <>Into your <InlineCode>server.cfg</InlineCode>. They&apos;re right there.</> },
  { title: "Start the server", body: "Wails connects and updates itself. Go touch grass." },
];

const FAQ = [
  {
    q: "Does it work with ESX / QBCore?",
    a: "Yep. Wails is standalone and runs next to ESX, QBCore or whatever you're using. No framework edits needed.",
  },
  { q: "Will it lag my server?", a: "No. It's built to run next to your framework with minimal overhead." },
  {
    q: "What if it bans the wrong guy?",
    a: "Every automated ban comes with a clip and a screenshot, so you can check it yourself. If it was wrong, unban in one click. Put staff and testers in a bypass group so they never get hit.",
  },
  {
    q: "Does it catch [insert menu name]?",
    a: "We don't name menus, cheaters read websites too. No anticheat catches literally everything. We just make cheating on your server a really bad idea.",
  },
  {
    q: "I run more than one server.",
    a: "One license per server, because it's tied to your server IP. All your servers show up in the same panel.",
  },
  {
    q: "How do I pay?",
    a: "Crypto works instantly in the shop. Rather pay with PayPal, Paysafecard or a gift card? Open a ticket on Discord and we'll sort it. Heads up: all sales are final, so ask first if you're unsure.",
  },
];

function formatViews(views: number) {
  return views >= 1000 ? `${(views / 1000).toFixed(1).replace(/\.0$/, "")}K` : String(views);
}

function InlineCode({ children }: { children: React.ReactNode }) {
  return <code className="border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[13px] font-bold text-white">{children}</code>;
}

function Kicker({ children }: { children: React.ReactNode }) {
  return <p className="font-mono text-xs font-bold lowercase tracking-[0.12em] text-primary">{"// "}{children}</p>;
}

function SectionTitle({ children, accent }: { children: React.ReactNode; accent: string }) {
  return (
    <h2 className="mt-3 text-balance font-display text-[40px] uppercase leading-[0.95] sm:text-6xl md:text-[76px]">
      {children} <span className="text-primary">{accent}</span>
    </h2>
  );
}

function PlayIcon({ size = "size-16" }: { size?: string }) {
  return (
    <span className={`grid ${size} place-items-center bg-primary`}>
      <span className="ml-1 border-y-[11px] border-l-[18px] border-y-transparent border-l-white" />
    </span>
  );
}

function ClipLink({ id, label, title }: { id: string; label: string; title: string }) {
  return (
    <a
      href={tiktokVideoUrl(id)}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-7 flex max-w-[340px] items-center gap-3 border border-zinc-800 bg-zinc-900/60 p-2 transition-colors hover:border-primary"
    >
      <Image src={CLIP_THUMBNAILS[id]} alt="" width={42} height={75} className="aspect-[9/16] w-[42px] object-cover" />
      <span>
        <span className="block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-primary">{label}</span>
        <span className="text-sm font-bold">{title}</span>
      </span>
    </a>
  );
}

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-black text-white">
      <PublicNav />

      <main>
        {/* Hero */}
        <section className="site-glow overflow-hidden">
          <div className="mx-auto grid max-w-6xl items-center gap-8 px-4 pb-20 pt-12 md:px-6 lg:grid-cols-[1.1fr_0.9fr] lg:pb-24 lg:pt-16">
            <div>
              <Kicker>anticheat for fivem</Kicker>
              <h1 className="mt-5 font-display text-[56px] uppercase leading-[0.9] sm:text-[84px] lg:text-[96px] xl:text-[104px]">
                <span className="block">
                  <span className="site-strike">Cheaters</span>?
                </span>
                <span className="block text-primary">Banned.</span>
                <span className="block">Server? Chill.</span>
              </h1>
              <p className="mt-7 max-w-[30em] text-lg leading-8 text-zinc-400">
                Wails catches cheaters, saves <b className="text-white">the clip as proof</b> and lets you watch{" "}
                <b className="text-white">16 players live</b>. You just vibe.
              </p>
              <div className="mt-8 flex flex-wrap gap-4">
                <Button
                  className="h-[50px] rounded-none px-6 font-display text-[19px] uppercase tracking-wide"
                  nativeButton={false}
                  render={<Link href="/register" />}
                >
                  Get Wails →
                </Button>
                <Button
                  variant="outline"
                  className="h-[50px] rounded-none border-zinc-700 bg-transparent px-6 font-display text-[19px] uppercase tracking-wide text-white hover:border-white"
                  nativeButton={false}
                  render={<Link href="#clips" />}
                >
                  Watch the clips
                </Button>
              </div>
              <ul className="mt-9 flex flex-wrap gap-x-6 gap-y-2 font-mono text-xs font-bold text-zinc-400">
                {["from €15 / month", "every detection included", "no framework drama"].map((chip) => (
                  <li key={chip} className="flex items-center gap-2 before:size-1.5 before:bg-primary before:content-['']">
                    {chip}
                  </li>
                ))}
              </ul>
            </div>

            <div className="site-fan relative grid h-[400px] place-items-center sm:h-[480px] lg:h-[560px]" aria-label="Wails clips on TikTok">
              <a href={tiktokVideoUrl(CLIPS[2].id)} target="_blank" rel="noopener noreferrer" aria-label={`Watch: ${CLIPS[2].title}`} className="site-phone site-phone-left w-[180px] sm:w-[240px]">
                <Image src={CLIP_THUMBNAILS[CLIPS[2].id]} alt="" fill sizes="(min-width: 640px) 240px, 180px" className="object-cover" />
              </a>
              <a href={tiktokVideoUrl(CLIPS[3].id)} target="_blank" rel="noopener noreferrer" aria-label={`Watch: ${CLIPS[3].title}`} className="site-phone site-phone-right w-[180px] sm:w-[240px]">
                <Image src={CLIP_THUMBNAILS[CLIPS[3].id]} alt="" fill sizes="(min-width: 640px) 240px, 180px" className="object-cover" />
              </a>
              <a
                href={tiktokVideoUrl(CLIPS[0].id)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Watch: ${CLIPS[0].title}`}
                className="site-phone z-10 w-[205px] border-primary shadow-[0_30px_70px_-20px_oklch(0.55_0.24_25/0.6)] sm:w-[272px]"
              >
                <Image src={CLIP_THUMBNAILS[CLIPS[0].id]} alt="" fill sizes="(min-width: 640px) 272px, 205px" priority className="object-cover" />
                <span className="absolute inset-0 grid place-items-center">
                  <PlayIcon />
                </span>
                <span className="absolute bottom-2.5 left-2.5 bg-black/70 px-2 py-1.5 font-mono text-xs font-bold">▶ {formatViews(CLIPS[0].views)}</span>
              </a>
              <p className="absolute inset-x-0 bottom-0 text-center font-mono text-xs font-bold text-zinc-400">
                {formatViews(TOTAL_VIEWS)} views on{" "}
                <a href={TIKTOK_URL} target="_blank" rel="noopener noreferrer" className="text-white underline-offset-4 hover:underline">
                  @wailsac.eu
                </a>
              </p>
            </div>
          </div>
        </section>

        <SiteTicker />

        {/* Clips */}
        <section id="clips" className="scroll-mt-20 py-20 md:py-24">
          <div className="mx-auto max-w-6xl px-4 md:px-6">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div>
                <Kicker>we&apos;re on tiktok btw</Kicker>
                <SectionTitle accent="cooked.">Cheaters getting</SectionTitle>
                <p className="mt-4 text-lg text-zinc-400">Grab popcorn. 🍿</p>
              </div>
              <Button
                className="h-10 rounded-none px-4 font-display text-base uppercase tracking-wide"
                nativeButton={false}
                render={<a href={TIKTOK_URL} target="_blank" rel="noopener noreferrer" />}
              >
                Follow @wailsac.eu
              </Button>
            </div>

            <div className="mt-10 grid snap-x snap-mandatory auto-cols-[170px] grid-flow-col gap-5 overflow-x-auto pb-6 pt-2 sm:auto-cols-[220px]">
              {CLIPS.map((clip, index) => (
                <a key={clip.id} href={tiktokVideoUrl(clip.id)} target="_blank" rel="noopener noreferrer" className="group grid snap-start gap-3.5">
                  <span className="relative block aspect-[9/16] overflow-hidden border border-zinc-800 bg-black transition-[transform,border-color] duration-200 group-hover:-translate-y-1 group-hover:border-primary">
                    <Image src={CLIP_THUMBNAILS[clip.id]} alt="" fill sizes="(min-width: 640px) 220px, 170px" className="object-cover" />
                    <span className="absolute inset-0 grid place-items-center opacity-0 transition-opacity group-hover:opacity-100">
                      <PlayIcon size="size-12" />
                    </span>
                    {index === 0 && (
                      <span className="absolute left-2 top-2 bg-primary px-2 py-1 font-display text-xs uppercase tracking-wide">most watched</span>
                    )}
                    <span className="absolute bottom-2 left-2 bg-black/70 px-1.5 py-1 font-mono text-[11px] font-bold">▶ {formatViews(clip.views)}</span>
                  </span>
                  <span className="text-[15px] font-bold leading-snug">{clip.title}</span>
                </a>
              ))}
            </div>
          </div>
        </section>

        {/* Detections */}
        <section id="detections" className="scroll-mt-20 pb-20 md:pb-24">
          <div className="mx-auto max-w-6xl px-4 md:px-6">
            <Kicker>detections</Kicker>
            <SectionTitle accent="banned.">What gets you</SectionTitle>
            <p className="mt-4 max-w-xl text-lg text-zinc-400">The short version. You choose what&apos;s on, per server.</p>

            <div className="mt-11 grid gap-px border border-zinc-800 bg-zinc-800 sm:grid-cols-2 lg:grid-cols-4">
              {DETECTIONS.map((detection, index) => (
                <div key={detection.title} className="flex flex-col gap-3.5 bg-black p-6 transition-colors hover:bg-zinc-950">
                  <span className="font-mono text-[11px] font-bold tracking-[0.1em] text-primary">{String(index + 1).padStart(2, "0")}</span>
                  <h3 className="font-display text-[25px] uppercase leading-none tracking-wide">{detection.title}</h3>
                  <ul className="flex flex-wrap gap-1.5">
                    {detection.items.map((item) => (
                      <li key={item} className="border border-zinc-800 px-2 py-1.5 font-mono text-xs font-semibold text-zinc-400">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <Link href="/register" className="flex flex-col justify-between gap-4 bg-primary p-6 transition-colors hover:bg-red-500">
                <h3 className="font-display text-[28px] uppercase leading-none tracking-wide">
                  All of it.
                  <br />
                  Every plan.
                </h3>
                <p className="text-[15px] text-white/90">No premium tier, no add-ons.</p>
                <span className="font-display text-4xl leading-none">→</span>
              </Link>
            </div>
          </div>
        </section>

        {/* Panel */}
        <section id="panel" className="scroll-mt-20 pb-20 md:pb-24">
          <div className="mx-auto max-w-6xl px-4 md:px-6">
            <Kicker>the panel</Kicker>
            <SectionTitle accent="Ban it. Done.">See it.</SectionTitle>

            <div className="mt-11 grid gap-7">
              <div className="landing-showcase-frame">
                <div className="landing-showcase-surface grid lg:grid-cols-[minmax(0,1.45fr)_minmax(300px,0.75fr)]">
                  <div className="relative min-h-64 overflow-hidden border-b border-zinc-800 bg-black lg:min-h-[430px] lg:border-b-0 lg:border-r">
                    <span className="absolute left-4 top-4 z-10 bg-primary px-2.5 py-1.5 font-display text-[15px] uppercase leading-none tracking-wide">● live</span>
                    <Image
                      src={multistreamShot}
                      alt="Wails Multistream with a live FiveM player feed, FPS, ping, player info and moderation buttons"
                      quality={SCREENSHOT_QUALITY}
                      sizes="(min-width: 1024px) 720px, 100vw"
                      className="h-full w-full object-cover object-left"
                    />
                  </div>
                  <div className="flex flex-col justify-center p-6 sm:p-9">
                    <Kicker>multistream</Kicker>
                    <h3 className="mt-3 font-display text-[34px] uppercase leading-none sm:text-[44px]">
                      16 players. <span className="text-primary">1 screen.</span>
                    </h3>
                    <p className="mt-4 text-zinc-400">Suspicious guy? Just watch his screen live.</p>
                    <ul className="mt-6 grid gap-2.5 text-[15px] text-zinc-200">
                      {["Up to 16 streams at once", "FPS, ping, playtime, ban history", "Ban, kick or DM him right from the stream"].map((item) => (
                        <li key={item} className="flex gap-3 before:font-extrabold before:text-primary before:content-['→']">
                          {item}
                        </li>
                      ))}
                    </ul>
                    <ClipLink id="7690955279386676513" label="watch the clip" title="Streamer vs cheater · 1.7K views" />
                  </div>
                </div>
              </div>

              <div className="landing-showcase-frame landing-showcase-frame-delayed">
                <div className="landing-showcase-surface grid lg:grid-cols-[minmax(0,1fr)_300px]">
                  <div className="flex flex-col justify-center p-6 sm:p-9">
                    <Kicker>ban evidence</Kicker>
                    <h3 className="mt-3 font-display text-[34px] uppercase leading-none sm:text-[44px]">
                      “I did nothing.” <span className="text-primary">Here&apos;s the clip.</span>
                    </h3>
                    <p className="mt-4 text-zinc-400">
                      Every automated ban comes with receipts. Video, screenshot, detection, date. Discussion over.
                    </p>
                    <ul className="mt-6 grid gap-x-6 gap-y-2.5 text-[15px] text-zinc-200 sm:grid-cols-2">
                      {["Clip + screenshot side by side", "Detection and date right there", "All in one ban page", "Was it a mistake? Unban in 1 click"].map((item) => (
                        <li key={item} className="flex gap-3 before:font-extrabold before:text-primary before:content-['→']">
                          {item}
                        </li>
                      ))}
                    </ul>
                    <ClipLink id="7691250997271743776" label="watch the clip" title="“I did nothing” (he did something)" />
                  </div>
                  <div className="relative h-[420px] overflow-hidden border-t border-zinc-800 bg-black sm:h-[520px] lg:border-l lg:border-t-0">
                    <Image
                      src={banEvidenceShot}
                      alt="Wails ban receipt with detection, video evidence, screenshot and unban button"
                      fill
                      quality={SCREENSHOT_QUALITY}
                      sizes="(min-width: 1024px) 300px, 100vw"
                      className="object-cover object-[center_58%]"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-7 grid gap-4 md:grid-cols-3">
              {[
                ["Your admins are safe", "Put your staff in a bypass group. No more banning your own team."],
                ["All servers, 1 panel", "Bans, clips and player IDs for every server you run. One login."],
                ["Light. Like, really.", "Runs next to your framework without lagging your server."],
              ].map(([title, body]) => (
                <div key={title} className="border border-zinc-800 bg-zinc-950 p-6">
                  <h3 className="font-display text-[26px] uppercase leading-none">{title}</h3>
                  <p className="mt-2.5 text-[15px] text-zinc-400">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Setup */}
        <section id="setup" className="scroll-mt-20 pb-20 md:pb-24">
          <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 md:px-6 lg:grid-cols-2">
            <div>
              <Kicker>setup</Kicker>
              <SectionTitle accent="That's it.">4 steps.</SectionTitle>
              <ol className="mt-8 grid gap-3">
                {STEPS.map((step, index) => (
                  <li key={step.title} className="grid grid-cols-[52px_minmax(0,1fr)] items-center gap-4">
                    <span className="grid size-[52px] place-items-center border border-primary/50 bg-primary/10 font-display text-[26px] text-red-400">
                      {index + 1}
                    </span>
                    <div>
                      <h3 className="font-display text-[22px] uppercase leading-tight tracking-wide">{step.title}</h3>
                      <p className="text-[15px] text-zinc-400">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <CopyCodeBlock
              label="server.cfg"
              code={SERVER_CFG}
              footer={
                <>
                  Stuck? Check the{" "}
                  <Link href="/docs" className="text-white underline-offset-4 hover:underline">
                    docs
                  </Link>{" "}
                  or open a ticket on{" "}
                  <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="text-white underline-offset-4 hover:underline">
                    Discord
                  </a>
                  .
                </>
              }
            />
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="scroll-mt-20 pb-20 md:pb-24">
          <div className="mx-auto max-w-6xl px-4 md:px-6">
            <Kicker>pricing</Kicker>
            <SectionTitle accent="Every plan.">Every detection.</SectionTitle>
            <p className="mt-4 text-lg text-zinc-400">No “premium detections”. You just pick how long.</p>
            <PlanGrid />
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="scroll-mt-20 pb-20 md:pb-24">
          <div className="mx-auto grid max-w-6xl items-start gap-8 px-4 md:px-6 lg:grid-cols-[0.8fr_1.2fr] lg:gap-12">
            <div>
              <Kicker>faq</Kicker>
              <SectionTitle accent="questions.">Quick</SectionTitle>
              <p className="mt-4 text-lg text-zinc-400">
                Still stuck? Open a ticket on{" "}
                <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="text-white underline-offset-4 hover:underline">
                  Discord
                </a>
                .
              </p>
            </div>
            <div className="border-t border-zinc-800">
              {FAQ.map((item, index) => (
                <details key={item.q} open={index === 0} className="group border-b border-zinc-800">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-5 py-5 text-[17px] font-bold transition-colors hover:text-red-400 [&::-webkit-details-marker]:hidden">
                    {item.q}
                    <span className="shrink-0 font-display text-3xl leading-none text-primary transition-transform group-open:rotate-45">+</span>
                  </summary>
                  <p className="-mt-1 mb-5 max-w-[40em] text-zinc-400">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="site-glow-bottom border-t border-zinc-800 py-24 text-center md:py-28">
          <div className="mx-auto max-w-6xl px-4 md:px-6">
            <h2 className="font-display text-[48px] uppercase leading-[0.9] sm:text-[80px] md:text-[112px]">
              Ur next cheater
              <br />
              is <span className="text-primary">loading in.</span>
            </h2>
            <p className="mt-5 text-lg text-zinc-400">Be ready before he spawns.</p>
            <div className="mt-9 flex flex-wrap justify-center gap-4">
              <Button
                className="h-[50px] rounded-none px-6 font-display text-[19px] uppercase tracking-wide"
                nativeButton={false}
                render={<Link href="/register" />}
              >
                Get Wails →
              </Button>
              <Button
                variant="outline"
                className="h-[50px] rounded-none border-zinc-700 bg-transparent px-6 font-display text-[19px] uppercase tracking-wide text-white hover:border-white"
                nativeButton={false}
                render={<Link href="/shop" />}
              >
                See prices
              </Button>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
