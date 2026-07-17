import { Check } from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const PLANS = [
  { name: "Basic", price: 9.99, features: ["1 server", "All core detections", "Community support"] },
  { name: "Pro", price: 19.99, features: ["3 servers", "All detections including beta", "Priority support", "API access"], highlighted: true },
  { name: "Business", price: 39.99, features: ["10 servers", "All detections", "Dedicated support", "Extended API access"] },
  { name: "Enterprise", price: 0, features: ["Unlimited servers", "SLA", "Custom detections", "Account manager"], custom: true },
];

export default function PublicShopPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNav />
      <div className="mx-auto max-w-6xl px-4 py-16 md:px-6">
        <div className="mb-10 text-center">
          <h1 className="text-3xl font-bold">Pricing</h1>
          <p className="mt-2 text-muted-foreground">Choose the plan that fits your server.</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {PLANS.map((plan) => (
            <Card key={plan.name} className={plan.highlighted ? "border-primary" : undefined}>
              <CardHeader>
                <CardTitle>{plan.name}</CardTitle>
                <p className="text-2xl font-bold">
                  {plan.custom ? "On request" : `${plan.price.toFixed(2)} €`}
                  {!plan.custom && <span className="text-sm font-normal text-muted-foreground">/month</span>}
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
                  {plan.custom ? "Contact us" : "Register"}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
