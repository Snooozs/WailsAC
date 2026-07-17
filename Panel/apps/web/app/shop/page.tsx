import { Check } from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const PLANS = [
  { name: "1 month", price: 15, duration: "30 days" },
  { name: "3 months", price: 30, duration: "90 days" },
  { name: "Lifetime", price: 80, duration: null, highlighted: true },
];

const FEATURES = ["All detections", "Live console and player feed", "Multistream", "Dashboard access"];

export default function PublicShopPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNav />
      <div className="mx-auto max-w-6xl px-4 py-16 md:px-6">
        <div className="mb-10 text-center">
          <h1 className="text-3xl font-bold">Pricing</h1>
          <p className="mt-2 text-muted-foreground">Choose how long you want to protect your server.</p>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {PLANS.map((plan) => (
            <Card key={plan.name} className={plan.highlighted ? "border-primary" : undefined}>
              <CardHeader>
                <CardTitle>{plan.name}</CardTitle>
                <p className="text-2xl font-bold">
                  {plan.price.toFixed(2)} €
                  {plan.duration && <span className="text-sm font-normal text-muted-foreground"> / {plan.duration}</span>}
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
                  variant={plan.highlighted ? "default" : "outline"}
                  nativeButton={false}
                  render={<Link href="/register" />}
                >
                  Register
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
