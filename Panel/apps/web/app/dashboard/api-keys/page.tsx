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
        description="Zugriff auf die Wails-API für eigene Integrationen"
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button className="rounded-none" />}>
              <Plus className="size-4" /> Neuer Key
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>API-Key erstellen</DialogTitle>
                <DialogDescription>
                  Das Tageslimit richtet sich nach der Laufzeit der gewählten Lizenz.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="space-y-2">
                  <Label>Name</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="z.B. Discord Bot Integration" className="rounded-none" />
                </div>
                <div className="space-y-2">
                  <Label>Lizenz</Label>
                  <Select value={licenseId} onValueChange={(value) => setLicenseId(value ?? "")}>
                    <SelectTrigger className="w-full rounded-none">
                      <SelectValue placeholder="Lizenz auswählen" />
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
                          toast.success("API-Key erstellt");
                          setOpen(false);
                          setName("");
                          setLicenseId("");
                        },
                      }
                    )
                  }
                >
                  Erstellen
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
                    toast.success("Secret in Zwischenablage kopiert");
                  }}
                >
                  <Copy className="size-3" /> {key.secretKeyMasked}
                </button>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Tageslimit</span>
                    <span>{key.dailyLimit} Requests/Tag</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Stundenlimit</span>
                    <span>
                      {key.hourlyLimit ? `${key.hourlyLimit} Requests/Std. (bis ${formatDate(key.paidPlanExpiresAt!)})` : "Kein aktiver Plan"}
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Erstellt {formatDate(key.createdAt)}</span>
                  <span>{key.lastUsedAt ? `Zuletzt genutzt ${formatRelative(key.lastUsedAt)}` : "Noch nie genutzt"}</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Dialog
                    open={pickerOpenForKeyId === key.id}
                    onOpenChange={(o) => setPickerOpenForKeyId(o ? key.id : null)}
                  >
                    <DialogTrigger render={<Button variant="outline" size="sm" className="w-full rounded-none" />}>
                      <TrendingUp className="size-4" /> Mehr Access
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>API-Plan wählen</DialogTitle>
                        <DialogDescription>Erhöht das Stundenlimit für diesen Key für 30 Tage.</DialogDescription>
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
                            <span>{plan.priceEur.toFixed(2)} €/Monat</span>
                          </Button>
                        ))}
                      </div>
                    </DialogContent>
                  </Dialog>
                  <AlertDialog>
                    <AlertDialogTrigger render={<Button variant="outline" size="sm" className="w-full rounded-none text-destructive" />}>
                      <Trash2 className="size-4" /> Widerrufen
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>API-Key widerrufen?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Alle Integrationen, die diesen Key nutzen, verlieren sofort den Zugriff.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel className="rounded-none">Abbrechen</AlertDialogCancel>
                        <AlertDialogAction
                          className="rounded-none"
                          onClick={() => {
                            revokeKey.mutate(key.id);
                            toast.success("API-Key widerrufen");
                          }}
                        >
                          Widerrufen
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
          toast.success("API-Plan aktiviert");
          setUpgradePlan(null);
          setCheckoutKeyId(null);
        }}
      />
    </div>
  );
}
