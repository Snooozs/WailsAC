"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRedeemCode } from "@/lib/queries";

export default function RedeemPage() {
  const router = useRouter();
  const [key, setKey] = useState("");
  const redeem = useRedeemCode();

  function submit() {
    if (!key.trim()) return;
    redeem.mutate(key.trim(), {
      onSuccess: (license) => {
        toast.success(`License redeemed: ${license.serverName}`);
        setKey("");
        router.push(`/dashboard/server/${license.id}`);
      },
      onError: (error: unknown) => {
        const message = error instanceof Error ? error.message : "";
        if (message === "invalid_code") toast.error("Invalid code");
        else if (message === "already_redeemed") toast.error("This code has already been redeemed");
        else if (message === "code_expired") toast.error("This code has expired. Request a new one in our Discord");
        else toast.error("Redemption failed");
      },
    });
  }

  return (
    <div className="flex-1 p-4 md:p-6">
      <PageHeader title="Redeem a license" description="Activate a purchased license or voucher code" />
      <div className="mt-6 max-w-md">
        <Card>
          <CardHeader>
            <CardTitle>Enter key</CardTitle>
            <CardDescription>Format: REDEEM-XXXX-XXXX-XXXX</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="redeem-code">License or voucher code</Label>
              <Input
                id="redeem-code"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && submit()}
                placeholder="REDEEM-XXXX-XXXX-XXXX"
                className="rounded-none font-mono"
              />
            </div>
            <Button className="w-full rounded-none" disabled={!key.trim() || redeem.isPending} onClick={submit}>
              {redeem.isPending ? "Redeeming…" : "Redeem"}
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
