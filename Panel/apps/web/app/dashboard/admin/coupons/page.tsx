"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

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
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { useCoupons, useCreateCoupon, useDeleteCoupon, useToggleCoupon } from "@/lib/queries";

function CreateCouponDialog() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [discountType, setDiscountType] = useState<"PERCENTAGE" | "FIXED">("PERCENTAGE");
  const [discountAmount, setDiscountAmount] = useState("10");
  const [maxUses, setMaxUses] = useState("");
  const [validLatestVersions, setValidLatestVersions] = useState("");
  const createCoupon = useCreateCoupon();

  const reset = () => {
    setCode("");
    setDiscountAmount("10");
    setMaxUses("");
    setValidLatestVersions("");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button className="rounded-none" />}>
        <Plus className="size-4" /> New coupon
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create coupon</DialogTitle>
          <DialogDescription>Discount code for the store.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Code</Label>
            <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. SUMMER25" className="rounded-none font-mono" />
          </div>
          <div className="space-y-2">
            <Label>Latest versions (optional)</Label>
            <Input value={validLatestVersions} onChange={(e) => setValidLatestVersions(e.target.value)} placeholder="e.g. 1.0.0, 1.1.0 (empty = all)" className="rounded-none font-mono" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Type</Label>
              <Select value={discountType} onValueChange={(v) => setDiscountType((v as "PERCENTAGE" | "FIXED") ?? "PERCENTAGE")}>
                <SelectTrigger className="w-full rounded-none">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PERCENTAGE">Percentage</SelectItem>
                  <SelectItem value="FIXED">Fixed amount (€)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Discount</Label>
              <Input type="number" min={1} value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} className="rounded-none" />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Maximum uses (optional)</Label>
            <Input type="number" min={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} placeholder="Unlimited" className="rounded-none" />
          </div>
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={!code.trim() || !discountAmount || createCoupon.isPending}
            onClick={() =>
              createCoupon.mutate(
                {
                  code: code.trim(),
                  discountType,
                  discountAmount: Number(discountAmount),
                  maxUses: maxUses ? Number(maxUses) : null,
                  expiresAt: null,
                  validLatestVersions: validLatestVersions.split(",").map((v) => v.trim()).filter(Boolean),
                },
                {
                  onSuccess: () => {
                    toast.success("Coupon created");
                    setOpen(false);
                    reset();
                  },
                  onError: (error) => toast.error(error.message === "code_taken" ? "Code is already in use" : "Could not create coupon"),
                }
              )
            }
          >
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminCouponsPage() {
  const { data: coupons, isLoading } = useCoupons();
  const toggleCoupon = useToggleCoupon();
  const deleteCoupon = useDeleteCoupon();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Coupons" description="Manage store discount codes" actions={<CreateCouponDialog />} />
      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Discount</TableHead>
                <TableHead>Used</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Active</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {coupons?.map((coupon) => (
                <TableRow key={coupon.id}>
                  <TableCell className="font-mono font-medium">{coupon.code}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="rounded-none">
                      {coupon.discountType === "PERCENTAGE" ? `${coupon.discountAmount}%` : `${coupon.discountAmount} €`}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    {coupon.usedCount}
                    {coupon.maxUses ? ` / ${coupon.maxUses}` : ""}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{coupon.expiresAt ? formatDate(coupon.expiresAt) : "Never"}</TableCell>
                  <TableCell>
                    <Switch checked={coupon.isActive} onCheckedChange={() => toggleCoupon.mutate(coupon.id)} />
                  </TableCell>
                  <TableCell className="text-right">
                    <AlertDialog>
                      <AlertDialogTrigger render={<Button size="icon-sm" variant="outline" className="rounded-none text-destructive" />}>
                        <Trash2 className="size-4" />
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete coupon {coupon.code}?</AlertDialogTitle>
                          <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            className="rounded-none"
                            onClick={() => {
                              deleteCoupon.mutate(coupon.id);
                              toast.success("Coupon deleted");
                            }}
                          >
                            Delete
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
