"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { CheckoutDialog } from "@/components/checkout-dialog";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { usePlans } from "@/lib/queries";

const FEATURES = ["All detections", "Live console and player feed", "Multistream", "Dashboard access"];
const BUY_ANIMATION_MS = 360;

type SelectedPlan = { id: string; label: string; priceEur: number };

export default function ShopPage() {
  const { data: plans, isLoading } = usePlans();
  const [selected, setSelected] = useState<SelectedPlan | null>(null);
  const [activatingPlanId, setActivatingPlanId] = useState<string | null>(null);
  const activationTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (activationTimeout.current !== null) clearTimeout(activationTimeout.current);
  }, []);

  function selectPlan(plan: SelectedPlan) {
    if (activationTimeout.current !== null) return;

    setActivatingPlanId(plan.id);
    const animationDelay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : BUY_ANIMATION_MS;
    activationTimeout.current = setTimeout(() => {
      activationTimeout.current = null;
      setActivatingPlanId(null);
      setSelected(plan);
    }, animationDelay);
  }

  return <div className="flex-1 space-y-6 p-4 md:p-6">
    <PageHeader title="Shop" description="Choose a plan and pay by crypto or through a support ticket" />
    {isLoading ? <div className="grid gap-4 md:grid-cols-3">{Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-64 w-full" />)}</div> : <div className="grid gap-4 md:grid-cols-3">
      {plans?.licensePlans.map((plan) => <Card key={plan.id} className="shop-plan-card"><CardHeader><CardTitle>{plan.label}</CardTitle><p className="text-2xl font-bold">{plan.priceEur.toFixed(2)} €{plan.durationDays !== null && <span className="text-sm font-normal text-muted-foreground"> / {plan.durationDays} days</span>}</p></CardHeader><CardContent className="space-y-4"><ul className="space-y-2 text-sm">{FEATURES.map((feature) => <li key={feature} className="flex items-center gap-2"><Check className="size-4 text-primary" /> {feature}</li>)}</ul><Button className={plan.id === "lifetime" ? "shop-plan-button shop-plan-button-featured w-full rounded-none" : "shop-plan-button w-full rounded-none"} variant="outline" data-activating={activatingPlanId === plan.id ? "" : undefined} aria-busy={activatingPlanId === plan.id} onClick={() => selectPlan(plan)}>Buy</Button></CardContent></Card>)}
    </div>}
    <CheckoutDialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)} planId={selected?.id ?? null} planLabel={selected?.label ?? ""} priceEur={selected?.priceEur ?? 0} onDelivered={(licenseKey) => { if (licenseKey) toast.success(`License created: ${licenseKey}`); }} />
  </div>;
}
