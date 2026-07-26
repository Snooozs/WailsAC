"use client";

import { ExternalLink, MoreHorizontal, Plus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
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
  useAdminLicenses,
  useCreateLicense,
  useDeleteLicense,
  useModifyLicenseDuration,
  useResetLicenseIp,
  useToggleLicenseBan,
} from "@/lib/queries";
import type { AdminLicense, DurationUnit } from "@/lib/api/client";
import type { License } from "@/lib/types";

const DURATION_LABEL: Record<DurationUnit, string> = {
  day: "1 day",
  week: "1 week",
  month: "1 month",
  "3months": "3 months",
  lifetime: "Lifetime",
};

const NEW_LICENSE_DURATION_OPTIONS: Array<{
  value: DurationUnit;
  label: string;
  durationDays: number | null;
  licenseType: License["licenseType"];
}> = [
  { value: "day", label: "1 day", durationDays: 1, licenseType: "TRIAL" },
  { value: "week", label: "1 week", durationDays: 7, licenseType: "TRIAL" },
  { value: "month", label: "1 month", durationDays: 30, licenseType: "TRIAL" },
  { value: "3months", label: "3 months", durationDays: 90, licenseType: "TRIAL" },
  { value: "lifetime", label: "Lifetime", durationDays: null, licenseType: "LIFETIME" },
];

function CreateLicenseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [serverName, setServerName] = useState("");
  const [duration, setDuration] = useState<DurationUnit>("month");
  const createLicense = useCreateLicense();
  const selection = NEW_LICENSE_DURATION_OPTIONS.find((option) => option.value === duration)!;

  function create() {
    createLicense.mutate(
      {
        serverName: serverName.trim(),
        licenseType: selection.licenseType,
        durationDays: selection.durationDays,
      },
      {
        onSuccess: () => {
          setServerName("");
          setDuration("month");
          onOpenChange(false);
          toast.success("License created");
        },
        onError: () => toast.error("Could not create license"),
      }
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create license</DialogTitle>
          <DialogDescription>Creates a new license record. Its server can be connected later through the normal IP binding flow.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="new-license-server-name">Server name</Label>
            <Input
              id="new-license-server-name"
              value={serverName}
              onChange={(event) => setServerName(event.target.value)}
              placeholder="e.g. Wails Roleplay"
              className="rounded-none"
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-license-duration">Duration</Label>
            <select
              id="new-license-duration"
              value={duration}
              onChange={(event) => setDuration(event.target.value as DurationUnit)}
              className="h-9 w-full border bg-background px-2 text-sm"
            >
              {NEW_LICENSE_DURATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" className="rounded-none" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button className="rounded-none" disabled={!serverName.trim() || createLicense.isPending} onClick={create}>
            {createLicense.isPending ? "Creating…" : "Create license"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BanReasonDialog({ license, open, onOpenChange }: { license: AdminLicense; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [reason, setReason] = useState("");
  const toggleBan = useToggleLicenseBan();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Suspend {license.serverName}</DialogTitle>
          <DialogDescription>A reason is required and remains visible to staff until the license is unsuspended.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label>Reason</Label>
          <Input value={reason} onChange={(event) => setReason(event.target.value)} className="rounded-none" placeholder="e.g. chargeback" />
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={reason.trim().length < 3 || toggleBan.isPending}
            onClick={() =>
              toggleBan.mutate(
                { id: license.id, banReason: reason.trim() },
                {
                  onSuccess: () => {
                    toast.success(`${license.serverName} suspended`);
                    onOpenChange(false);
                    setReason("");
                  },
                  onError: () => toast.error("A suspension reason of at least 3 characters is required"),
                }
              )
            }
          >
            Suspend
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LicenseRow({ license }: { license: AdminLicense }) {
  const router = useRouter();
  const info = license.serverInfo;
  const toggleBan = useToggleLicenseBan();
  const deleteLicense = useDeleteLicense();
  const resetIp = useResetLicenseIp();
  const modifyDuration = useModifyLicenseDuration();
  const [banDialogOpen, setBanDialogOpen] = useState(false);
  const [resetIpConfirm, setResetIpConfirm] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const detailUrl = `/dashboard/admin/servers/${license.id}`;

  return (
    <TableRow className="cursor-pointer" onClick={() => router.push(detailUrl)}>
      <TableCell className="font-mono text-xs">{license.licenseKey}</TableCell>
      <TableCell>
        <p className="font-medium">{license.serverName}</p>
        <p className="font-mono text-xs text-muted-foreground">{license.serverIp ?? "IP not bound"}</p>
      </TableCell>
      <TableCell>
        <TierBadge tier={license.licenseType} />
      </TableCell>
      <TableCell>
        <OnlineBadge isOnline={info?.isOnline ?? false} />
      </TableCell>
      <TableCell className="text-muted-foreground">{license.expiresAt ? formatDate(license.expiresAt) : "Never"}</TableCell>
      <TableCell>
        {license.isBanned ? (
          <div className="max-w-52 text-left">
            <Badge variant="outline" className="rounded-none border-primary/50 text-primary">
              Suspended
            </Badge>
            {license.banReason && <p className="mt-1 truncate text-xs text-muted-foreground">{license.banReason}</p>}
          </div>
        ) : (
          <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
            Active
          </Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-1" onClick={(event) => event.stopPropagation()}>
          <Button
            size="icon-sm"
            variant="outline"
            className="rounded-none"
            onClick={() => router.push(detailUrl)}
            title="Open admin details"
          >
            <ExternalLink className="size-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="outline" className="rounded-none" />}>
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="rounded-none">
              <DropdownMenuItem
                onClick={() => {
                  if (license.isBanned) {
                    toggleBan.mutate({ id: license.id }, { onSuccess: () => toast.success(`${license.serverName} unsuspended`) });
                  } else {
                    setBanDialogOpen(true);
                  }
                }}
              >
                {license.isBanned ? "Unsuspend" : "Suspend"}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setResetIpConfirm(true)}>Reset IP</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Add duration</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {(Object.keys(DURATION_LABEL) as DurationUnit[]).map((unit) => (
                    <DropdownMenuItem
                      key={unit}
                      onClick={() =>
                        modifyDuration.mutate(
                          { id: license.id, action: "add", unit },
                          { onSuccess: () => toast.success(`${DURATION_LABEL[unit]} added`) }
                        )
                      }
                    >
                      {DURATION_LABEL[unit]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Remove duration</DropdownMenuSubTrigger>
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
                              onSuccess: () => toast.success(`${DURATION_LABEL[unit]} removed`),
                              onError: (error) =>
                                toast.error(error.message === "license_is_lifetime" ? "License is lifetime" : "Operation failed"),
                            }
                          )
                        }
                      >
                        {DURATION_LABEL[unit]}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setDeleteConfirm(true)}>
                Delete license
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <BanReasonDialog license={license} open={banDialogOpen} onOpenChange={setBanDialogOpen} />

        <AlertDialog open={resetIpConfirm} onOpenChange={setResetIpConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Reset server IP for {license.serverName}?</AlertDialogTitle>
              <AlertDialogDescription>The server must enter its IP in the panel again before it can reconnect.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="rounded-none"
                onClick={() => resetIp.mutate(license.id, { onSuccess: () => toast.success("IP reset") })}
              >
                Reset
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={deleteConfirm} onOpenChange={setDeleteConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Permanently delete {license.serverName}?</AlertDialogTitle>
              <AlertDialogDescription>
                Empty servers only can be deleted. Servers with player or ban history are retained so the audit history stays permanent.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                className="rounded-none"
                onClick={() =>
                  deleteLicense.mutate(license.id, {
                    onSuccess: () => toast.success(`${license.serverName} deleted`),
                    onError: () => toast.error("Could not delete license"),
                  })
                }
              >
                Delete permanently
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </TableCell>
    </TableRow>
  );
}

export default function AdminServersPage() {
  const { data: licenses, isLoading } = useAdminLicenses();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const filtered = (licenses ?? []).filter((license) =>
    `${license.serverName} ${license.licenseKey} ${license.serverIp ?? ""}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Servers"
        description={`${licenses?.length ?? 0} licenses / servers in total`}
        actions={
          <Button className="rounded-none" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" /> Create license
          </Button>
        }
      />
      <CreateLicenseDialog open={createOpen} onOpenChange={setCreateOpen} />
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input
          placeholder="License key, server name or IP…"
          className="rounded-none pl-8"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>License key</TableHead>
                <TableHead>Server</TableHead>
                <TableHead>Tier</TableHead>
                <TableHead>Connection</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>License status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((license) => (
                <LicenseRow key={license.id} license={license} />
              ))}
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="p-8 text-center text-sm text-muted-foreground">
                    No licenses match this search.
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
