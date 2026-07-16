import { Check } from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const PLANS = [
  { name: "Basic", price: 9.99, features: ["1 Server", "Alle Main-Detections", "Community-Support"] },
  { name: "Pro", price: 19.99, features: ["3 Server", "Alle Detections inkl. Beta", "Priority-Support", "API-Zugriff"], highlighted: true },
  { name: "Business", price: 39.99, features: ["10 Server", "Alle Detections", "Dedizierter Support", "API-Zugriff (erweitert)"] },
  { name: "Enterprise", price: 0, features: ["Unbegrenzt Server", "SLA", "Custom-Detections", "Account-Manager"], custom: true },
];

export default function PublicShopPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNav />
      <div className="mx-auto max-w-6xl px-4 py-16 md:px-6">
        <div className="mb-10 text-center">
          <h1 className="text-3xl font-bold">Preise</h1>
          <p className="mt-2 text-muted-foreground">Wähle den Plan, der zu deinem Server passt.</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {PLANS.map((plan) => (
            <Card key={plan.name} className={plan.highlighted ? "border-primary" : undefined}>
              <CardHeader>
                <CardTitle>{plan.name}</CardTitle>
                <p className="text-2xl font-bold">
                  {plan.custom ? "Auf Anfrage" : `${plan.price.toFixed(2)} €`}
                  {!plan.custom && <span className="text-sm font-normal text-muted-foreground">/Monat</span>}
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <ul className="space-y-2 text-sm">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-center gap-2">
                      <Check className="size-4 text-primary" /> {feature}
                    </li>
                  ))}
                </ul>
                <Button
                  className="w-full rounded-none"
                  variant={plan.highlighted ? "default" : "outline"}
                  nativeButton={false}
                  render={<Link href="/register" />}
                >
                  {plan.custom ? "Kontakt aufnehmen" : "Registrieren"}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
