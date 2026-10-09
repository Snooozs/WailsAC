import { Button } from "@/components/ui/button";
import { DISCORD_URL } from "@/lib/site-links";

const FEATURES = ["All detections", "Live console + player feed", "Multistream", "Dashboard"];

export function PlanGrid() {
  return (
    <div className="mt-12 max-w-2xl border border-primary bg-[linear-gradient(180deg,oklch(0.55_0.24_25/0.16),var(--card)_60%)] p-7 md:p-10">
      <span className="font-mono text-xs font-bold uppercase tracking-[0.14em] text-zinc-400">licenses</span>
      <h3 className="mt-3 font-display text-4xl uppercase leading-[0.95] md:text-5xl">Not for sale right now.</h3>
      <p className="mt-4 text-[15px] leading-7 text-zinc-300">
        Licenses can&apos;t be bought at the moment. If you want to run Wails on your server, join our Discord and open
        a ticket.
      </p>
      <ul className="mt-5 grid gap-2 text-[15px] text-zinc-200">
        {FEATURES.map((feature) => (
          <li key={feature} className="flex gap-2.5 before:font-black before:text-green-400 before:content-['✓']">
            {feature}
          </li>
        ))}
      </ul>
      <Button
        className="mt-7 h-[50px] rounded-none px-6 font-display text-[19px] uppercase tracking-wide"
        nativeButton={false}
        render={<a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" />}
      >
        Join the Discord ↗
      </Button>
    </div>
  );
}
