"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { CheckoutDialog } from "@/components/checkout-dialog";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { usePlans } from "@/lib/queries";

const FEATURES = ["Alle Detections", "Live-Konsole & Live-Player-Feed", "Multistream", "Panel-Dashboard-Zugriff"];

export default function ShopPage() {
  const { data: plans, isLoading } = usePlans();
  const [selected, setSelected] = useState<{ id: string; label: string; priceEur: number } | null>(null);

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Shop" description="Lizenzen kaufen — Bezahlung per Krypto über Heleket" />

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-3">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {plans?.licensePlans.map((plan) => (
            <Card key={plan.id} className={plan.id === "lifetime" ? "border-primary" : undefined}>
              <CardHeader>
                <CardTitle>{plan.label}</CardTitle>
                <p className="text-2xl font-bold">
                  {plan.priceEur.toFixed(2)} €
                  {plan.durationDays !== null && (
                    <span className="text-sm font-normal text-muted-foreground"> / {plan.durationDays} Tage</span>
                  )}
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <ul className="space-y-2 text-sm">
                  {FEATURES.map((feature) => (
                    <li key={feature} className="flex items-center gap-2">
                      <Check className="size-4 text-primary" /> {feature}
                    </li>
                  ))}
                </ul>
                <Button
                  className="w-full rounded-none"
                  variant={plan.id === "lifetime" ? "default" : "outline"}
                  onClick={() => setSelected(plan)}
                >
                  Kaufen
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <CheckoutDialog
        open={selected !== null}
        onOpenChange={(open) => !open && setSelected(null)}
        planId={selected?.id ?? null}
        planLabel={selected?.label ?? ""}
        priceEur={selected?.priceEur ?? 0}
        onDelivered={(licenseKey) => {
          if (licenseKey) toast.success(`Lizenz erstellt: ${licenseKey}`);
        }}
      />
    </div>
  );
}
