"use client";
/* eslint-disable @next/next/no-img-element -- provider returns a data-URL QR image. */

import { useEffect, useState, type ReactNode } from "react";
import { Bitcoin, CheckCircle2, Gift, Loader2, Ticket, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { useCreateCheckout, usePaymentStatus, usePlans } from "@/lib/queries";
import type { CheckoutResult } from "@/lib/api/client";

type CheckoutDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  planId: string | null;
  planLabel: string;
  priceEur: number;
  apiKeyId?: string;
  onDelivered?: (licenseKey: string | null) => void;
};

const DISCORD_TICKET_URL = process.env.NEXT_PUBLIC_DISCORD_URL ?? "https://discord.gg/6bCaNecCZQ";
type PaymentMethod = "crypto" | "paypal" | "giftcard";

export function CheckoutDialog(props: CheckoutDialogProps) {
  if (!props.open || !props.planId) return null;
  return <CheckoutDialogSession {...props} planId={props.planId} />;
}

function CheckoutDialogSession({ open, onOpenChange, planId, planLabel, priceEur, apiKeyId, onDelivered }: CheckoutDialogProps & { planId: string }) {
  const { data: plans } = usePlans();
  const [currencyId, setCurrencyId] = useState("");
  const [invoice, setInvoice] = useState<CheckoutResult | null>(null);
  const [couponCode, setCouponCode] = useState("");
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const createCheckout = useCreateCheckout();
  const status = usePaymentStatus(invoice?.orderId ?? null);

  useEffect(() => {
    if (status.data?.status === "paid") onDelivered?.(status.data.deliveredLicenseKey ?? null);
  }, [status.data, onDelivered]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Buy {planLabel}</DialogTitle><DialogDescription>{priceEur.toFixed(2)} € — choose a payment method.</DialogDescription></DialogHeader>

        {!invoice && !method && <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-3">
          <PaymentMethodCard onClick={() => setMethod("paypal")} icon={<span className="text-xl font-bold text-[#009cde]">P</span>} title="PayPal" detail="via support ticket" />
          <PaymentMethodCard onClick={() => setMethod("giftcard")} icon={<Gift className="size-5 text-emerald-400" />} title="Gift cards" detail="Paysafe and more" />
          <PaymentMethodCard onClick={() => setMethod("crypto")} icon={<Bitcoin className="size-5 text-orange-400" />} title="Crypto" detail="Instant automated payment" highlighted />
        </div><p className="text-center text-xs text-muted-foreground">PayPal and gift cards are handled manually through a ticket.</p></div>}

        {!invoice && method === "paypal" && <ManualPayment method="PayPal" icon={<span className="text-2xl font-bold text-[#009cde]">P</span>} onBack={() => setMethod(null)} />}
        {!invoice && method === "giftcard" && <ManualPayment method="Gift cards" icon={<Gift className="size-7 text-emerald-400" />} onBack={() => setMethod(null)} />}

        {!invoice && method === "crypto" && <div className="space-y-4"><p className="text-sm text-muted-foreground">Choose a cryptocurrency for the automated checkout.</p>
          <Select value={currencyId} onValueChange={(value) => setCurrencyId(value ?? "")}><SelectTrigger className="w-full rounded-none"><SelectValue placeholder="Select payment currency" /></SelectTrigger><SelectContent>{plans?.currencies.map((c) => <SelectItem key={c.id} value={c.id}>{c.label} ({c.networkLabel})</SelectItem>)}</SelectContent></Select>
          <Input value={couponCode} onChange={(event) => setCouponCode(event.target.value.toUpperCase())} placeholder="Coupon code (optional)" className="rounded-none font-mono" />
          <p className="text-xs text-muted-foreground">Crypto payments require a final total of at least 1.00 EUR after discounts.</p>
          <DialogFooter><Button variant="ghost" className="rounded-none" onClick={() => setMethod(null)}>Back</Button><Button className="rounded-none" disabled={!currencyId || createCheckout.isPending} onClick={() => createCheckout.mutate({ planId, currencyId, apiKeyId, couponCode: couponCode.trim() || undefined }, { onSuccess: setInvoice, onError: (error) => toast.error(error.message === "payments_not_configured" ? "Payment is temporarily unavailable" : error.message === "payment_amount_below_minimum" ? "The discounted total is below the 1.00 EUR crypto minimum" : "The payment could not be created") })}>{createCheckout.isPending && <Loader2 className="size-4 animate-spin" />} Create payment</Button></DialogFooter>
        </div>}

        {invoice && status.data?.status !== "paid" && status.data?.status !== "failed" && <div className="space-y-3 text-sm">
          {invoice.addressQrCode && <div><span className="sr-only">Payment QR code</span><img src={invoice.addressQrCode} alt="Payment QR code" className="mx-auto size-48" /></div>}
          <div className="space-y-1"><p className="text-muted-foreground">Address</p><p className="break-all font-mono text-xs">{invoice.address}</p></div><div className="flex justify-between"><span className="text-muted-foreground">Amount</span><span className="font-mono">{invoice.payerAmount} {invoice.payerCurrency}</span></div><div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Waiting for payment…</div></div>}
        {status.data?.status === "paid" && <div className="flex flex-col items-center gap-2 py-4 text-center"><CheckCircle2 className="size-10 text-emerald-500" /><p className="font-medium">Payment received</p>{status.data.deliveredLicenseKey && <p className="break-all font-mono text-xs text-muted-foreground">{status.data.deliveredLicenseKey}</p>}</div>}
        {status.data?.status === "failed" && <div className="flex flex-col items-center gap-2 py-4 text-center"><XCircle className="size-10 text-destructive" /><p className="font-medium">Payment failed</p></div>}
      </DialogContent>
    </Dialog>
  );
}

function PaymentMethodCard({ onClick, icon, title, detail, highlighted = false }: { onClick: () => void; icon: ReactNode; title: string; detail: string; highlighted?: boolean }) {
  return <button type="button" onClick={onClick} className={`flex flex-col items-center gap-3 rounded-none border p-5 text-center transition-colors hover:border-primary hover:bg-primary/5 ${highlighted ? "border-primary/50 bg-primary/5" : "border-border bg-muted/20"}`}><div className="flex size-10 items-center justify-center rounded-full bg-muted/30">{icon}</div><span className="font-medium">{title}</span><span className="text-xs text-muted-foreground">{detail}</span></button>;
}

function ManualPayment({ method, icon, onBack }: { method: string; icon: ReactNode; onBack: () => void }) {
  return <div className="flex flex-col items-center gap-5 py-4 text-center"><div className="flex size-14 items-center justify-center rounded-full bg-muted/30">{icon}</div><div><p className="font-medium">{method} via support ticket</p><p className="mt-1 max-w-sm text-sm text-muted-foreground">This payment method is handled manually. Open a ticket and include the selected plan. Do not send gift card codes before staff confirms the ticket.</p></div><a href={DISCORD_TICKET_URL} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center justify-center rounded-none bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><Ticket className="mr-2 size-4" />Open support ticket</a><Button variant="ghost" className="rounded-none" onClick={onBack}>Back</Button></div>;
}
