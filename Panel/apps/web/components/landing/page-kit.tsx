import { type Lang, LANDING_COPY } from "./copy";
import { LandingFooter } from "./landing-footer";
import { Ico } from "./icons";
import { LandingNav } from "./landing-nav";
import { ParticleField } from "./particle-field";
import { DISCORD_URL } from "@/lib/site-links";

/** Frame for every public page except the landing page: particles, floating nav, footer. */
export function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="lp lp-page">
      <ParticleField />
      <LandingNav accessHref="/shop" />
      <main>{children}</main>
      <LandingFooter accessHref="/shop" />
    </div>
  );
}

export function PageHeader({
  kicker,
  title,
  accent,
  description,
  children,
}: {
  kicker: string;
  title: string;
  accent?: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section className="phead">
      <div className="in">
        <p className="kick">{kicker}</p>
        <h1>
          {title} {accent && <em>{accent}</em>}
        </h1>
        {description && <p>{description}</p>}
        {children && <div className="cta">{children}</div>}
      </div>
    </section>
  );
}

/** The "not for sale" card, shared by the landing page and /shop. */
export function AccessCard({ lang = "en" }: { lang?: Lang }) {
  const text = LANDING_COPY[lang].access;
  return (
    <div className="access">
      <div className="l">
        <h3>{text.title}</h3>
        <p>{text.text}</p>
        <a className="btn white" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
          <Ico name="chat" />
          {text.button}
        </a>
      </div>
      <ul className="r">
        {text.points.map((point) => (
          <li key={point}>
            <Ico name="check" />
            {point}
          </li>
        ))}
      </ul>
    </div>
  );
}
