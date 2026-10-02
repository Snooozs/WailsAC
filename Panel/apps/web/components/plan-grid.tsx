import Link from "next/link";

import { Button } from "@/components/ui/button";
import { DISCORD_URL } from "@/lib/site-links";

// Prices mirror LICENSE_PLANS in apps/server/src/lib/plans.ts.
const PLANS = [
  { name: "1 month", price: 15, note: "try it out" },
  { name: "3 months", price: 30, note: "€10 a month" },
  { name: "Lifetime", price: 80, note: "pay once. done forever.", best: true },
];

const PLAN_FEATURES = ["All detections", "Live console + player feed", "Multistream", "Dashboard"];

const PAYMENT_METHODS = [
  { name: "Crypto", note: "instant", instant: true },
  { name: "PayPal", note: "via ticket" },
  { name: "Paysafecard", note: "via ticket" },
  { name: "Gift cards", note: "via ticket" },
];

export function PlanGrid() {
  return (
    <>
      <div className="mt-12 grid max-w-md items-end gap-7 md:max-w-none md:grid-cols-3 md:gap-5">
        {PLANS.map((plan) => (
          <div
            key={plan.name}
            className={`relative flex flex-col gap-4 border p-7 ${
              plan.best
                ? "border-primary bg-[linear-gradient(180deg,oklch(0.55_0.24_25/0.16),var(--card)_60%)] py-10"
                : "border-zinc-800 bg-zinc-950"
            }`}
          >
            {plan.best && (
              <span className="absolute -right-px -top-px bg-white px-2.5 py-1.5 font-display text-[15px] uppercase leading-none tracking-wide text-black">
                best deal fr
              </span>
            )}
            <span className="font-mono text-xs font-bold uppercase tracking-[0.14em] text-zinc-400">{plan.name}</span>
            <span className="font-display text-7xl leading-[0.9] tabular-nums">€{plan.price}</span>
            <span className="-mt-1.5 font-mono text-xs font-bold text-zinc-500">{plan.note}</span>
            <ul className="grid gap-2 text-[15px] text-zinc-200">
              {PLAN_FEATURES.map((feature) => (
                <li key={feature} className="flex gap-2.5 before:font-black before:text-green-400 before:content-['✓']">
                  {feature}
                </li>
              ))}
            </ul>
            <Button
              variant={plan.best ? "default" : "outline"}
              className={`mt-2 h-[50px] rounded-none font-display text-[19px] uppercase tracking-wide ${
                plan.best ? "" : "border-zinc-700 bg-transparent text-white hover:border-white"
              }`}
              nativeButton={false}
              render={<Link href="/register" />}
            >
              Get {plan.name}
            </Button>
          </div>
        ))}
      </div>
      <div className="mt-9 flex flex-wrap items-center gap-2.5">
        <span className="mr-1.5 font-mono text-xs font-bold uppercase tracking-[0.12em] text-zinc-500">Pay with</span>
        {PAYMENT_METHODS.map((method) => (
          <span key={method.name} className="inline-flex items-baseline gap-2 border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-bold">
            {method.name}
            <small className={`font-mono text-[11px] font-semibold ${method.instant ? "text-green-400" : "text-zinc-500"}`}>{method.note}</small>
          </span>
        ))}
      </div>
      <p className="mt-4 text-[15px] text-zinc-400">
        PayPal, Paysafe or gift cards? Open a ticket on{" "}
        <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="text-white underline-offset-4 hover:underline">
          Discord
        </a>
        , we don&apos;t bite.
      </p>
    </>
  );
}
