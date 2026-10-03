"use client";

import { Copy, KeyRound, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { useCreateRedemptionKeys, useDeleteRedemptionKey, useRedemptionKeys } from "@/lib/queries";
import type { RedemptionKeyDuration } from "@/lib/api/client";
import type { RedemptionKey } from "@/lib/types";

const DURATION_OPTIONS: Array<{ value: RedemptionKeyDuration; label: string }> = [
  { value: "day", label: "1 day" },
  { value: "week", label: "1 week" },
  { value: "month", label: "1 month" },
  { value: "3months", label: "3 months" },
  { value: "lifetime", label: "Lifetime" },
];

// Mirrors how routes/redeem.ts computes the license end: a fixed end date wins, only a LIFETIME key
// never expires, and any other key without durationDays falls back to the 365-day default.
function formatDuration(key: Pick<RedemptionKey, "licenseType" | "durationDays" | "licenseExpiresAt">) {
  if (key.licenseExpiresAt) return `Until ${formatDate(key.licenseExpiresAt)}`;
  if (key.licenseType === "LIFETIME") return "Lifetime";
  const durationDays = key.durationDays ?? 365;
  if (durationDays === 1) return "1 day";
  if (durationDays === 7) return "1 week";
  if (durationDays === 30) return "1 month";
  if (durationDays === 90) return "3 months";
  return `${durationDays} days`;
}

export function GenerateRedemptionKeysDialog() {
  const [open, setOpen] = useState(false);
  const [duration, setDuration] = useState<RedemptionKeyDuration>("month");
  const [count, setCount] = useState("1");
  const createKeys = useCreateRedemptionKeys();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button className="rounded-none" />}>
        <Plus className="size-4" /> Generate Keys
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate redemption keys</DialogTitle>
          <DialogDescription>Creates single-use codes for /dashboard/redeem.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Duration</Label>
            <Select value={duration} onValueChange={(value) => setDuration((value as RedemptionKeyDuration) ?? "month")}>
              <SelectTrigger className="w-full rounded-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DURATION_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Quantity</Label>
            <Input type="number" min={1} max={50} value={count} onChange={(event) => setCount(event.target.value)} className="rounded-none" />
          </div>
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={createKeys.isPending}
            onClick={() =>
              createKeys.mutate(
                { duration, count: Math.min(50, Math.max(1, Number(count) || 1)) },
                {
                  onSuccess: (keys) => {
                    toast.success(`${keys.length} key(s) generated`);
                    setOpen(false);
                  },
                  onError: () => toast.error("Could not generate keys"),
                }
              )
            }
          >
            Generate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RedemptionKeysTable() {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const { data, isLoading } = useRedemptionKeys(search);
  const deleteKey = useDeleteRedemptionKey();

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  return (
    <section className="space-y-3 pt-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Redemption Keys</h2>
          <p className="text-sm text-muted-foreground">{data?.pagination.totalCount ?? 0} available keys</p>
        </div>
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input placeholder="Search codes…" className="rounded-none pl-8" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} />
        </div>
      </div>
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.keys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell>
                    <button
                      type="button"
                      className="flex items-center gap-1.5 font-mono text-xs hover:text-primary"
                      onClick={() => {
                        navigator.clipboard.writeText(key.code);
                        toast.success("Code copied");
                      }}
                    >
                      <Copy className="size-3" /> {key.code}
                    </button>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatDuration(key)}</TableCell>
                  <TableCell>
                    {key.redeemedAt ? (
                      <Badge variant="outline" className="rounded-none border-muted-foreground/30 text-muted-foreground">
                        Redeemed {key.redeemedByUsername ? `by ${key.redeemedByUsername}` : ""}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
                        <KeyRound className="size-3" /> Available
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(key.createdAt)}</TableCell>
                  <TableCell className="text-right">
                    <AlertDialog>
                      <AlertDialogTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="outline"
                            className="rounded-none text-destructive"
                            aria-label={`Delete redemption key ${key.code}`}
                          />
                        }
                      >
                        <Trash2 className="size-4" />
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete this redemption key?</AlertDialogTitle>
                          <AlertDialogDescription>
                            The available key {key.code} will be permanently deleted. This cannot be undone.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            className="rounded-none"
                            disabled={deleteKey.isPending}
                            onClick={() =>
                              deleteKey.mutate(key.id, {
                                onSuccess: () => toast.success("Redemption key deleted"),
                                onError: () => toast.error("Could not delete redemption key"),
                              })
                            }
                          >
                            Delete
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </TableCell>
                </TableRow>
              ))}
              {data?.keys.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    No keys found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
