"use client";

import { MoreHorizontal, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { OnlineBadge, TierBadge } from "@/components/status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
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
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import {
  useLicenses,
  useModifyLicenseDuration,
  useResetLicenseIp,
  useServerInfo,
  useToggleLicenseBan,
} from "@/lib/queries";
import type { DurationUnit } from "@/lib/api/client";
import type { License } from "@/lib/types";

const DURATION_LABEL: Record<DurationUnit, string> = {
  week: "1 Woche",
  month: "1 Monat",
  "3months": "3 Monate",
  lifetime: "Lifetime",
};

function BanReasonDialog({ license, open, onOpenChange }: { license: License; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [reason, setReason] = useState("");
  const toggleBan = useToggleLicenseBan();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{license.serverName} sperren</DialogTitle>
          <DialogDescription>Optionaler Grund, wird auf der Server-Detailseite angezeigt.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label>Grund</Label>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} className="rounded-none" placeholder="z.B. Chargeback" />
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={toggleBan.isPending}
            onClick={() =>
              toggleBan.mutate(
                { id: license.id, banReason: reason || undefined },
                {
                  onSuccess: () => {
                    toast.success(`${license.serverName} gesperrt`);
                    onOpenChange(false);
                    setReason("");
                  },
                }
              )
            }
          >
            Sperren
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LicenseRow({ license }: { license: License }) {
  const { data: info } = useServerInfo(license.id);
  const toggleBan = useToggleLicenseBan();
  const resetIp = useResetLicenseIp();
  const modifyDuration = useModifyLicenseDuration();
  const [banDialogOpen, setBanDialogOpen] = useState(false);
  const [resetIpConfirm, setResetIpConfirm] = useState(false);

  return (
    <TableRow>
      <TableCell className="font-mono text-xs">{license.licenseKey}</TableCell>
      <TableCell className="font-medium">{license.serverName}</TableCell>
      <TableCell>
        <TierBadge tier={license.licenseType} />
      </TableCell>
      <TableCell>
        <OnlineBadge isOnline={info?.isOnline ?? false} />
      </TableCell>
      <TableCell className="text-muted-foreground">
        {license.expiresAt ? formatDate(license.expiresAt) : "Nie"}
      </TableCell>
      <TableCell>
        {license.isBanned ? (
          <Badge variant="outline" className="rounded-none border-primary/50 text-primary" title={license.banReason ?? undefined}>
            Gesperrt
          </Badge>
        ) : (
          <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
            Aktiv
          </Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant="outline" className="rounded-none" />}>
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="rounded-none">
            <DropdownMenuItem
              onClick={() => {
                if (license.isBanned) {
                  toggleBan.mutate({ id: license.id }, { onSuccess: () => toast.success(`${license.serverName} entsperrt`) });
                } else {
                  setBanDialogOpen(true);
                }
              }}
            >
              {license.isBanned ? "Entsperren" : "Sperren"}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setResetIpConfirm(true)}>IP zurücksetzen</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Laufzeit hinzufügen</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {(Object.keys(DURATION_LABEL) as DurationUnit[]).map((unit) => (
                  <DropdownMenuItem
                    key={unit}
                    onClick={() =>
                      modifyDuration.mutate(
                        { id: license.id, action: "add", unit },
                        { onSuccess: () => toast.success(`${DURATION_LABEL[unit]} hinzugefügt`) }
                      )
                    }
                  >
                    {DURATION_LABEL[unit]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Laufzeit entfernen</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {(Object.keys(DURATION_LABEL) as DurationUnit[])
                  .filter((unit) => unit !== "lifetime")
                  .map((unit) => (
                    <DropdownMenuItem
                      key={unit}
                      onClick={() =>
                        modifyDuration.mutate(
                          { id: license.id, action: "remove", unit },
                          {
                            onSuccess: () => toast.success(`${DURATION_LABEL[unit]} entfernt`),
                            onError: (error) =>
                              toast.error(error.message === "license_is_lifetime" ? "Lizenz ist Lifetime" : "Fehlgeschlagen"),
                          }
                        )
                      }
                    >
                      {DURATION_LABEL[unit]}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>

        <BanReasonDialog license={license} open={banDialogOpen} onOpenChange={setBanDialogOpen} />

        <AlertDialog open={resetIpConfirm} onOpenChange={setResetIpConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Server-IP von {license.serverName} zurücksetzen?</AlertDialogTitle>
              <AlertDialogDescription>
                Der Server muss danach seine IP neu im Panel eintragen, bevor er sich wieder verbinden kann.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="rounded-none">Abbrechen</AlertDialogCancel>
              <AlertDialogAction
                className="rounded-none"
                onClick={() => resetIp.mutate(license.id, { onSuccess: () => toast.success("IP zurückgesetzt") })}
              >
                Zurücksetzen
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </TableCell>
    </TableRow>
  );
}

export default function AdminLicensesPage() {
  const { data: licenses, isLoading } = useLicenses();
  const [search, setSearch] = useState("");

  const filtered = (licenses ?? []).filter((l) =>
    `${l.serverName} ${l.licenseKey}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Lizenzen" description={`${licenses?.length ?? 0} Lizenzen insgesamt`} />
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input placeholder="Lizenzschlüssel oder Servername…" className="rounded-none pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Key</TableHead>
                <TableHead>Server</TableHead>
                <TableHead>Tier</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Läuft ab</TableHead>
                <TableHead>Lizenzstatus</TableHead>
                <TableHead className="text-right">Aktion</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((license) => (
                <LicenseRow key={license.id} license={license} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
