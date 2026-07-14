"use client";

import { Copy, KeyRound, Plus, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { TierBadge } from "@/components/status-badge";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { useCreateRedemptionKeys, useRedemptionKeys } from "@/lib/queries";
import type { LicenseType } from "@/lib/types";

const LICENSE_TYPES: LicenseType[] = ["TRIAL", "BASIC", "PRO", "BUSINESS", "ENTERPRISE", "LIFETIME"];

function GenerateKeysDialog() {
  const [open, setOpen] = useState(false);
  const [licenseType, setLicenseType] = useState<LicenseType>("BASIC");
  const [durationDays, setDurationDays] = useState("365");
  const [count, setCount] = useState("1");
  const createKeys = useCreateRedemptionKeys();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button className="rounded-none" />}>
        <Plus className="size-4" /> Keys generieren
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Redemption-Keys generieren</DialogTitle>
          <DialogDescription>Erzeugt einmalig einlösbare Codes für /dashboard/redeem.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Lizenztyp</Label>
            <Select value={licenseType} onValueChange={(v) => setLicenseType((v as LicenseType) ?? "BASIC")}>
              <SelectTrigger className="w-full rounded-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LICENSE_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {licenseType !== "LIFETIME" && (
            <div className="space-y-2">
              <Label>Laufzeit (Tage)</Label>
              <Input
                type="number"
                min={1}
                value={durationDays}
                onChange={(e) => setDurationDays(e.target.value)}
                className="rounded-none"
              />
            </div>
          )}
          <div className="space-y-2">
            <Label>Anzahl</Label>
            <Input type="number" min={1} max={50} value={count} onChange={(e) => setCount(e.target.value)} className="rounded-none" />
          </div>
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={createKeys.isPending}
            onClick={() =>
              createKeys.mutate(
                {
                  licenseType,
                  durationDays: licenseType === "LIFETIME" ? null : Number(durationDays) || null,
                  count: Math.min(50, Math.max(1, Number(count) || 1)),
                },
                {
                  onSuccess: (keys) => {
                    toast.success(`${keys.length} Key(s) generiert`);
                    setOpen(false);
                  },
                  onError: () => toast.error("Generierung fehlgeschlagen"),
                }
              )
            }
          >
            Generieren
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminRedemptionKeysPage() {
  const [search, setSearch] = useState("");
  const { data, isLoading } = useRedemptionKeys(search);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Redemption-Keys"
        description={`${data?.pagination.totalCount ?? 0} Keys insgesamt`}
        actions={<GenerateKeysDialog />}
      />
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input placeholder="Code suchen…" className="rounded-none pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Typ</TableHead>
                <TableHead>Laufzeit</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Erstellt</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.keys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell>
                    <button
                      className="flex items-center gap-1.5 font-mono text-xs hover:text-primary"
                      onClick={() => {
                        navigator.clipboard.writeText(key.code);
                        toast.success("Code kopiert");
                      }}
                    >
                      <Copy className="size-3" /> {key.code}
                    </button>
                  </TableCell>
                  <TableCell>
                    <TierBadge tier={key.licenseType} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{key.durationDays ? `${key.durationDays} Tage` : "Lifetime"}</TableCell>
                  <TableCell>
                    {key.redeemedAt ? (
                      <Badge variant="outline" className="rounded-none border-muted-foreground/30 text-muted-foreground">
                        Eingelöst {key.redeemedByUsername ? `von ${key.redeemedByUsername}` : ""}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
                        <KeyRound className="size-3" /> Offen
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(key.createdAt)}</TableCell>
                </TableRow>
              ))}
              {data?.keys.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    Keine Keys gefunden.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
