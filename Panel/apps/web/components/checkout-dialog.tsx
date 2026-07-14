"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCreateCheckout, usePaymentStatus, usePlans } from "@/lib/queries";
import type { CheckoutResult } from "@/lib/api/client";

type CheckoutDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  planId: string | null;
  planLabel: string;
  priceEur: number;
  /** Set only for API-plan purchases — identifies which existing key gets the raised quota. */
  apiKeyId?: string;
  onDelivered?: (licenseKey: string | null) => void;
};

export function CheckoutDialog({ open, onOpenChange, planId, planLabel, priceEur, apiKeyId, onDelivered }: CheckoutDialogProps) {
  const { data: plans } = usePlans();
  const [currencyId, setCurrencyId] = useState("");
  const [invoice, setInvoice] = useState<CheckoutResult | null>(null);
  const createCheckout = useCreateCheckout();
  const status = usePaymentStatus(invoice?.orderId ?? null);

  useEffect(() => {
    if (!open) {
      setInvoice(null);
      setCurrencyId("");
      createCheckout.reset();
    }
  }, [open]);

  useEffect(() => {
    if (status.data?.status === "paid") onDelivered?.(status.data.deliveredLicenseKey ?? null);
  }, [status.data, onDelivered]);

  if (!planId) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{planLabel} kaufen</DialogTitle>
          <DialogDescription>{priceEur.toFixed(2)} € — Bezahlung per Krypto über Heleket.</DialogDescription>
        </DialogHeader>

        {!invoice && (
          <div className="space-y-4">
            <Select value={currencyId} onValueChange={(value) => setCurrencyId(value ?? "")}>
              <SelectTrigger className="w-full rounded-none">
                <SelectValue placeholder="Zahlungswährung wählen" />
              </SelectTrigger>
              <SelectContent>
                {plans?.currencies.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.label} ({c.networkLabel})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DialogFooter>
              <Button
                className="rounded-none"
                disabled={!currencyId || createCheckout.isPending}
                onClick={() =>
                  createCheckout.mutate(
                    { planId, currencyId, apiKeyId },
                    {
                      onSuccess: setInvoice,
                      onError: (error) =>
                        toast.error(
                          error.message === "payments_not_configured"
                            ? "Zahlungsanbieter noch nicht konfiguriert"
                            : "Zahlung konnte nicht erstellt werden"
                        ),
                    }
                  )
                }
              >
                {createCheckout.isPending && <Loader2 className="size-4 animate-spin" />}
                Zahlung erstellen
              </Button>
            </DialogFooter>
          </div>
        )}

        {invoice && status.data?.status !== "paid" && status.data?.status !== "failed" && (
          <div className="space-y-3 text-sm">
            {invoice.addressQrCode && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={invoice.addressQrCode} alt="Zahlungs-QR-Code" className="mx-auto size-48" />
            )}
            <div className="space-y-1">
              <p className="text-muted-foreground">Adresse</p>
              <p className="break-all font-mono text-xs">{invoice.address}</p>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Betrag</span>
              <span className="font-mono">
                {invoice.payerAmount} {invoice.payerCurrency}
              </span>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Warte auf Zahlungseingang…
            </div>
          </div>
        )}

        {status.data?.status === "paid" && (
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <CheckCircle2 className="size-10 text-emerald-500" />
            <p className="font-medium">Zahlung erhalten</p>
            {status.data.deliveredLicenseKey && (
              <p className="break-all font-mono text-xs text-muted-foreground">{status.data.deliveredLicenseKey}</p>
            )}
          </div>
        )}

        {status.data?.status === "failed" && (
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <XCircle className="size-10 text-destructive" />
            <p className="font-medium">Zahlung fehlgeschlagen</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
