export function SitePageHeader({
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
    <section className="site-glow border-b border-zinc-800">
      <div className="mx-auto max-w-6xl px-4 py-16 md:px-6 md:py-20">
        <p className="font-mono text-xs font-bold lowercase tracking-[0.12em] text-primary">{"// "}{kicker}</p>
        <h1 className="mt-4 max-w-4xl font-display text-5xl uppercase leading-[0.95] md:text-7xl">
          {title} {accent && <span className="text-primary">{accent}</span>}
        </h1>
        {description && <p className="mt-5 max-w-2xl text-base leading-7 text-zinc-400 md:text-lg">{description}</p>}
        {children && <div className="mt-8 flex flex-wrap gap-3">{children}</div>}
      </div>
    </section>
  );
}
