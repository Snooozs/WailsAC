"use client";

import { Check } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DISCORD_URL } from "@/lib/site-links";

const FEATURES = ["All detections", "Live console and player feed", "Multistream", "Dashboard access"];

export default function ShopPage() {
  return <div className="flex-1 space-y-6 p-4 md:p-6">
    <PageHeader title="Get a license" description="Licenses can't be bought right now" />
    <Card className="max-w-xl">
      <CardHeader><CardTitle>Not for sale right now</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">To get a license, join our Discord and open a ticket. If you already have a redemption code, use the Redeem page.</p>
        <ul className="space-y-2 text-sm">{FEATURES.map((feature) => <li key={feature} className="flex items-center gap-2"><Check className="size-4 text-primary" /> {feature}</li>)}</ul>
        <Button className="rounded-none" nativeButton={false} render={<a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" />}>Open the Discord</Button>
      </CardContent>
    </Card>
  </div>;
}
