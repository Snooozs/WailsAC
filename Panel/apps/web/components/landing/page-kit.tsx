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

/** The access card, shared by the landing page and /shop: the free trial while it runs, "not for sale" after. */
export function AccessCard({ lang = "en", trial }: { lang?: Lang; trial: boolean }) {
  const text = LANDING_COPY[lang].access;
  const free = LANDING_COPY[lang].trial;
  return (
    <div className="access">
      <div className="l">
        {trial && <span className="tag">{free.badge}</span>}
        <h3>{trial ? free.title : text.title}</h3>
        <p>{trial ? free.text : text.text}</p>
        <a className="btn white" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
          <Ico name={trial ? "spark" : "chat"} />
          {trial ? free.button : text.button}
        </a>
        {trial && <small>{free.fine}</small>}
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

/** Beta prices next to the expected prices after the beta. Only shown while the trial runs. */
export function Pricing({ lang = "en" }: { lang?: Lang }) {
  const text = LANDING_COPY[lang].pricing;
  return (
    <div className="pricing">
      <h3>{text.title}</h3>
      <p>{text.text}</p>
      <div className="plans">
        {text.plans.map((plan) => (
          <div key={plan.name} className={plan.best ? "plan best" : "plan"}>
            <div className="name">
              {plan.name}
              {plan.best && <span>{text.best}</span>}
            </div>
            <div className="now">
              <b>{plan.now}</b>
              <span>{text.now}</span>
            </div>
            <div className="later">
              <span>{text.later}</span>
              <b>{plan.later}</b>
            </div>
          </div>
        ))}
      </div>
      <p className="note">{text.note}</p>
    </div>
  );
}
