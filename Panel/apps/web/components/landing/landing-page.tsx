import Image, { type StaticImageData } from "next/image";
import Link from "next/link";

import { JsonLd } from "@/components/json-ld";
import { faqJsonLd, organizationJsonLd, softwareJsonLd } from "@/lib/seo";
import { DISCORD_URL, tiktokVideoUrl } from "@/lib/site-links";
import { trialActive } from "@/lib/trial";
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

import { HOME, type Lang, LANDING_COPY, landingFaq } from "./copy";
import { Faq } from "./faq";
import { Ico } from "./icons";
import { LandingFooter } from "./landing-footer";
import { LandingNav } from "./landing-nav";
import { AccessCard, Pricing } from "./page-kit";
import { PanelDemo } from "./panel-demo";
import { ParticleField } from "./particle-field";

import "./landing.css";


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

/** The home page, in English at `/` and in German at `/de`. */
export function LandingPage({ lang }: { lang: Lang }) {
  const text = LANDING_COPY[lang];
  const home = HOME[lang];
  const trial = trialActive();
  const faq = landingFaq(lang, trial);
  return (
    <div className="lp">
      <JsonLd data={[organizationJsonLd(), softwareJsonLd(), faqJsonLd(faq, lang)]} />
      <ParticleField />
      <LandingNav lang={lang} />

      <main id="top">
        <section className="hero">
          <div className="in">
            <div>
              {trial && (
                <Link className="beta-pill" href={`${home}#access`}>
                  <b>{text.trial.badge}</b>
                  {text.trial.pill}
                </Link>
              )}
              <h1>Wails Anticheat</h1>
              <p>
                {text.hero.before}
                <em>{text.hero.emphasis}</em>
                {text.hero.after}
              </p>
              <div className="cta">
                <Link className="btn white" href={`${home}#access`}>
                  <Ico name="spark" />
                  {trial ? text.trial.heroCta : text.hero.access}
                </Link>
                <Link className="btn tint" href={`${home}#clips`}>
                  <Ico name="video" />
                  {text.hero.clips}
                </Link>
              </div>
              <div className="proof">
                <div className="stack">
                  {CLIPS.slice(0, 4).map((clip) => (
                    <Image key={clip.id} src={CLIP_THUMBNAILS[clip.id]} alt="" width={34} height={34} />
                  ))}
                </div>
                <span>
                  {text.hero.seenBefore}
                  <b>{formatViews(TOTAL_VIEWS)}</b>
                  {text.hero.seenAfter}
                </span>
              </div>
            </div>

            <PanelDemo />
          </div>
        </section>

        <section className="proofsec" id="clips">
          <div className="in">
            <h2>{text.clips.title}</h2>
            <p className="sub">
              {formatViews(TOTAL_VIEWS)} {text.clips.views}
            </p>
          </div>
          <div className="marquee">
            <ClipTrack clips={CLIPS.slice(0, 5)} />
            <ClipTrack clips={CLIPS.slice(5)} reverse />
          </div>
        </section>

        <section className="faq-sec" id="faq">
          <div className="in">
            <h2>{text.faqTitle}</h2>
            <Faq entries={faq} lang={lang} />
          </div>
        </section>

        <section className="access-sec" id="access">
          <div className="in">
            <h2>{text.accessTitle}</h2>
            <AccessCard lang={lang} trial={trial} />
            {trial && <Pricing lang={lang} />}
          </div>
        </section>

        <section className="help-sec" id="help">
          <div className="in">
            <div className="help">
              <div>
                <h3>{text.help.title}</h3>
                <p>{text.help.text}</p>
              </div>
              <div className="btns">
                <Link className="btn" href="/docs">
                  <Ico name="book" />
                  {text.help.docs}
                </Link>
                <a className="btn" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
                  <Ico name="chat" />
                  {text.help.discord}
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <LandingFooter lang={lang} />
    </div>
  );
}
