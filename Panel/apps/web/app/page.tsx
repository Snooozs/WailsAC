import type { Metadata } from "next";
import Image, { type StaticImageData } from "next/image";
import Link from "next/link";

import { Faq } from "@/components/landing/faq";
import { geist, geistMono } from "@/components/landing/fonts";
import { Ico } from "@/components/landing/icons";
import { LandingFooter } from "@/components/landing/landing-footer";
import { LandingNav } from "@/components/landing/landing-nav";
import { PanelDemo } from "@/components/landing/panel-demo";
import { ParticleField } from "@/components/landing/particle-field";
import { DISCORD_URL, tiktokVideoUrl } from "@/lib/site-links";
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

import "@/components/landing/landing.css";

export const metadata: Metadata = {
  title: "Wails Anticheat | FiveM anticheat",
  description:
    "Wails catches cheaters on your FiveM server, keeps a clip and a screenshot of every automated ban and lets you watch 16 players live.",
};

// View counts are a snapshot from the TikTok profile, not live numbers.
const CLIPS = [
  { id: "7691022101712588065", title: "6 cheats, 1 ban log", views: 9177 },
  { id: "7690955279386676513", title: "Streamer vs cheater", views: 1714 },
  { id: "7691250997271743776", title: "“I did nothing” (he did)", views: 1313 },
  { id: "7690584015383907617", title: "Caught mid-rampage", views: 1042 },
  { id: "7691669664291687712", title: "Your worst cheater story?", views: 1029 },
  { id: "7690910206967958816", title: "Admin banned?!", views: 934 },
  { id: "7691389910464433440", title: "New account. Same ban.", views: 884 },
  { id: "7691787502323076385", title: "Best cheater never gets in", views: 847 },
  { id: "7690454272542068000", title: "16 players, 1 screen", views: 541 },
  { id: "7691992188430912801", title: "Receipts for every ban", views: 366 },
];

const TOTAL_VIEWS = CLIPS.reduce((sum, clip) => sum + clip.views, 0);

// Static imports give the optimizer a content-hashed source, so the resized WebP is served as immutable.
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

const ACCESS_POINTS = [
  "Every detection, no premium tier",
  "Web panel for all your servers",
  "Live console and player feed",
  "Multistream",
  "Bypass groups for staff",
  "Updates itself",
];

function formatViews(views: number) {
  return views >= 1000 ? `${(views / 1000).toFixed(1).replace(/\.0$/, "")}K` : String(views);
}

/** One marquee row. The list is rendered twice so the CSS slide loops without a jump; the copy is hidden from assistive tech. */
function ClipTrack({ clips, reverse }: { clips: typeof CLIPS; reverse?: boolean }) {
  return (
    <div className={reverse ? "track rev" : "track"}>
      {[false, true].flatMap((duplicate) =>
        clips.map((clip) => (
          <a
            key={`${duplicate ? "copy" : "main"}-${clip.id}`}
            className="clip"
            href={tiktokVideoUrl(clip.id)}
            target="_blank"
            rel="noopener noreferrer"
            aria-hidden={duplicate || undefined}
            tabIndex={duplicate ? -1 : undefined}
          >
            <Image src={CLIP_THUMBNAILS[clip.id]} alt="" width={54} height={82} />
            <div>
              <b>{clip.title}</b>
              <span>{formatViews(clip.views)}</span>
            </div>
          </a>
        )),
      )}
    </div>
  );
}

export default function LandingPage() {
  return (
    <div className={`lp ${geist.variable} ${geistMono.variable}`}>
      <ParticleField />
      <LandingNav />

      <main id="top">
        <section className="hero">
          <div className="in">
            <div>
              <h1>Wails Anticheat</h1>
              <p>
                The FiveM anticheat that <em>proves</em> every ban. Built to keep cheaters off your server, with a clip and a
                screenshot saved for every automated ban.
              </p>
              <div className="cta">
                <Link className="btn white" href="/#access">
                  <Ico name="spark" />
                  Get access
                </Link>
                <Link className="btn tint" href="/#clips">
                  <Ico name="video" />
                  Watch the clips
                </Link>
              </div>
              <div className="proof">
                <div className="stack">
                  {CLIPS.slice(0, 4).map((clip) => (
                    <Image key={clip.id} src={CLIP_THUMBNAILS[clip.id]} alt="" width={34} height={34} />
                  ))}
                </div>
                <span>
                  Seen <b>{formatViews(TOTAL_VIEWS)}</b> times on TikTok
                </span>
              </div>
            </div>

            <PanelDemo />
          </div>
        </section>

        <section className="proofsec" id="clips">
          <div className="in">
            <h2>Cheaters getting cooked</h2>
            <p className="sub">{formatViews(TOTAL_VIEWS)} views on @wailsac.eu</p>
          </div>
          <div className="marquee">
            <ClipTrack clips={CLIPS.slice(0, 5)} />
            <ClipTrack clips={CLIPS.slice(5)} reverse />
          </div>
        </section>

        <section className="faq-sec" id="faq">
          <div className="in">
            <h2>Frequently asked questions</h2>
            <Faq />
          </div>
        </section>

        <section className="access-sec" id="access">
          <div className="in">
            <h2>Get access</h2>
            <div className="access">
              <div className="l">
                <h3>Not for sale right now.</h3>
                <p>
                  Licenses can&apos;t be bought at the moment. If you want to run Wails on your server, join our Discord and
                  open a ticket.
                </p>
                <a className="btn white" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
                  <Ico name="chat" />
                  Join the Discord
                </a>
              </div>
              <ul className="r">
                {ACCESS_POINTS.map((point) => (
                  <li key={point}>
                    <Ico name="check" />
                    {point}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="help-sec" id="help">
          <div className="in">
            <div className="help">
              <div>
                <h3>Need help?</h3>
                <p>Get in touch if you have questions or suggestions. Please check the docs before you contact support.</p>
              </div>
              <div className="btns">
                <Link className="btn" href="/docs">
                  <Ico name="book" />
                  Docs
                </Link>
                <a className="btn" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
                  <Ico name="chat" />
                  Join the Discord
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <LandingFooter />
    </div>
  );
}
