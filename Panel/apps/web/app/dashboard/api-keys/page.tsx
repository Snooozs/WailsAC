"use client";

import { Copy, Plus, TrendingUp, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { CheckoutDialog } from "@/components/checkout-dialog";
import { PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatRelative } from "@/lib/format";
import { useApiKeys, useCreateApiKey, useLicenses, usePlans, useRevokeApiKey } from "@/lib/queries";

export default function ApiKeysPage() {
  const { data: keys, isLoading } = useApiKeys();
  const { data: licenses } = useLicenses();
  const { data: plans } = usePlans();
  const createKey = useCreateApiKey();
  const revokeKey = useRevokeApiKey();
  const [name, setName] = useState("");
  const [licenseId, setLicenseId] = useState("");
  const [open, setOpen] = useState(false);
  const [pickerOpenForKeyId, setPickerOpenForKeyId] = useState<string | null>(null);
  const [checkoutKeyId, setCheckoutKeyId] = useState<string | null>(null);
  const [upgradePlan, setUpgradePlan] = useState<{ id: string; label: string; priceEur: number } | null>(null);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="API-Keys"
        description="Access the Wails API from your own integrations"
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button className="rounded-none" />}>
              <Plus className="size-4" /> New key
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create API key</DialogTitle>
                <DialogDescription>
                  The daily limit is based on the term of the selected license.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="space-y-2">
                  <Label>Name</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Discord bot integration" className="rounded-none" />
                </div>
                <div className="space-y-2">
                  <Label>License</Label>
                  <Select value={licenseId} onValueChange={(value) => setLicenseId(value ?? "")}>
                    <SelectTrigger className="w-full rounded-none">
                      <SelectValue placeholder="Select license" />
                    </SelectTrigger>
                    <SelectContent>
                      {licenses?.map((l) => (
                        <SelectItem key={l.id} value={l.id}>
                          {l.serverName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <DialogFooter>
                <Button
                  className="rounded-none"
                  disabled={!name.trim() || !licenseId || createKey.isPending}
                  onClick={() =>
                    createKey.mutate(
                      { name, licenseId },
                      {
                        onSuccess: () => {
                          toast.success("API key created");
                          setOpen(false);
                          setName("");
                          setLicenseId("");
                        },
                      }
                    )
                  }
                >
                  Create
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        }
      />

      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {keys?.map((key) => (
            <Card key={key.id}>
              <CardContent className="space-y-3 py-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{key.name}</p>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">{key.accessKey}</p>
                  </div>
                  <Badge variant="outline" className="rounded-none">
                    {key.status}
                  </Badge>
                </div>
                <button
                  className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    navigator.clipboard.writeText(key.secretKeyMasked);
                    toast.success("Secret copied to clipboard");
                  }}
                >
                  <Copy className="size-3" /> {key.secretKeyMasked}
                </button>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Daily limit</span>
                    <span>{key.dailyLimit} requests/day</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Hourly limit</span>
                    <span>
                      {key.hourlyLimit ? `${key.hourlyLimit} requests/hour (until ${formatDate(key.paidPlanExpiresAt!)})` : "No active plan"}
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Created {formatDate(key.createdAt)}</span>
                  <span>{key.lastUsedAt ? `Last used ${formatRelative(key.lastUsedAt)}` : "Never used"}</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Dialog
                    open={pickerOpenForKeyId === key.id}
                    onOpenChange={(o) => setPickerOpenForKeyId(o ? key.id : null)}
                  >
                    <DialogTrigger render={<Button variant="outline" size="sm" className="w-full rounded-none" />}>
                      <TrendingUp className="size-4" /> More access
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Select an API plan</DialogTitle>
                        <DialogDescription>Raises the hourly limit for this key for 30 days.</DialogDescription>
                      </DialogHeader>
                      <div className="grid gap-2">
                        {plans?.apiPlans.map((plan) => (
                          <Button
                            key={plan.id}
                            variant="outline"
                            className="w-full justify-between rounded-none"
                            onClick={() => {
                              setUpgradePlan(plan);
                              setCheckoutKeyId(key.id);
                              setPickerOpenForKeyId(null);
                            }}
                          >
                            <span>{plan.label}</span>
                            <span>{plan.priceEur.toFixed(2)} €/month</span>
                          </Button>
                        ))}
                      </div>
                    </DialogContent>
                  </Dialog>
                  <AlertDialog>
                    <AlertDialogTrigger render={<Button variant="outline" size="sm" className="w-full rounded-none text-destructive" />}>
                      <Trash2 className="size-4" /> Revoke
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Revoke API key?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Every integration using this key will lose access immediately.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          className="rounded-none"
                          onClick={() => {
                            revokeKey.mutate(key.id);
                            toast.success("API key revoked");
                          }}
                        >
                          Revoke
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <CheckoutDialog
        open={upgradePlan !== null}
        onOpenChange={(o) => {
          if (!o) {
            setUpgradePlan(null);
            setCheckoutKeyId(null);
          }
        }}
        planId={upgradePlan?.id ?? null}
        planLabel={upgradePlan?.label ?? ""}
        priceEur={upgradePlan?.priceEur ?? 0}
        apiKeyId={checkoutKeyId ?? undefined}
        onDelivered={() => {
          toast.success("API plan activated");
          setUpgradePlan(null);
          setCheckoutKeyId(null);
        }}
      />
    </div>
  );
}
