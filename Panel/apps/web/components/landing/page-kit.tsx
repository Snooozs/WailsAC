import { LandingFooter } from "./landing-footer";
import { geist, geistMono } from "./fonts";
import { Ico } from "./icons";
import { LandingNav } from "./landing-nav";
import { ParticleField } from "./particle-field";
import { DISCORD_URL } from "@/lib/site-links";

/** Frame for every public page except the landing page: particles, floating nav, footer. */
export function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className={`lp lp-page ${geist.variable} ${geistMono.variable}`}>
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
export function AccessCard() {
  const points = [
    "Every detection, no premium tier",
    "Web panel for all your servers",
    "Live console and player feed",
    "Multistream",
    "Bypass groups for staff",
    "Updates itself",
  ];
  return (
    <div className="access">
      <div className="l">
        <h3>Not for sale right now.</h3>
        <p>
          Licenses can&apos;t be bought at the moment. If you want to run Wails on your server, join our Discord and open a
          ticket.
        </p>
        <a className="btn white" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
          <Ico name="chat" />
          Join the Discord
        </a>
      </div>
      <ul className="r">
        {points.map((point) => (
          <li key={point}>
            <Ico name="check" />
            {point}
          </li>
        ))}
      </ul>
    </div>
  );
}
