"use client";

import { ExternalLink, Search, Trash2 } from "lucide-react";
import { useParams } from "next/navigation";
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
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import type { Ban as BanRecord } from "@/lib/types";
import { useBans, useDeleteBan } from "@/lib/queries";

function BanDetailSheet({
  ban,
  onOpenChange,
  licenseId,
}: {
  ban: BanRecord | null;
  onOpenChange: (open: boolean) => void;
  licenseId: string;
}) {
  const deleteBan = useDeleteBan(licenseId);

  return (
    <Sheet open={ban !== null} onOpenChange={onOpenChange}>
      <SheetContent>
        {ban && (
          <>
            <SheetHeader>
              <SheetTitle>{ban.playerName}</SheetTitle>
              <SheetDescription>Automated ban receipt</SheetDescription>
            </SheetHeader>
            <div className="space-y-4 overflow-y-auto px-4 pb-4">
              <section className="space-y-3 border bg-muted/30 p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Ban-Receipt</p>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Ban ID</p>
                  <p className="break-all font-mono text-xs">{ban.id}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Rule version</p>
                  <p className="font-mono text-xs">{ban.ruleVersion ?? "Not provided"}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Evidence hash (SHA-256)</p>
                  <p className="break-all font-mono text-xs">{ban.evidenceHash ?? "No evidence stored"}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Appeals</p>
                  {ban.appealDiscordUrl ? (
                    <a
                      href={ban.appealDiscordUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                    >
                      Server Discord <ExternalLink className="size-3" />
                    </a>
                  ) : (
                    <p className="text-sm text-muted-foreground">No server Discord configured.</p>
                  )}
                  <p className="text-xs text-muted-foreground">Wails does not handle appeals.</p>
                </div>
              </section>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Detection</p>
                <Badge variant="outline" className="rounded-none">
                  {ban.detectionType}
                </Badge>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Reason</p>
                <p className="text-sm">
                  {ban.reason ?? <span className="italic text-muted-foreground">Visible to Panel admins only</span>}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Banned by</p>
                <p className="text-sm">{ban.bannedBy}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Date</p>
                <p className="text-sm">{formatDate(ban.bannedAt)}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Evidence</p>
                {ban.evidenceUrl ? (
                  <div className="space-y-2">
                    <a
                      href={ban.evidenceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                    >
                      Open video and screenshot <ExternalLink className="size-3" />
                    </a>
                    <video
                      controls
                      preload="metadata"
                      crossOrigin="use-credentials"
                      className="aspect-video w-full border bg-black object-contain"
                    >
                      <source src={`${ban.evidenceUrl}/clip.webm`} type="video/webm" />
                    </video>
                    {/* Authenticated evidence proxy; Next Image cannot know this runtime URL. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`${ban.evidenceUrl}/screenshot.webp`}
                      alt={`Ban screenshot for ${ban.playerName ?? "player"}`}
                      width={1280}
                      height={720}
                      crossOrigin="use-credentials"
                      loading="lazy"
                      className="w-full border bg-black object-contain"
                    />
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">–</p>
                )}
              </div>
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Identifiers</p>
                {ban.identifiers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No identifiers stored.</p>
                ) : (
                  <div className="space-y-1 border">
                    {ban.identifiers.map((identifier) => (
                      <div
                        key={`${identifier.type}-${identifier.value}`}
                        className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs even:bg-muted/40"
                      >
                        <Badge variant="outline" className="rounded-none shrink-0">
                          {identifier.type}
                        </Badge>
                        <span className="truncate font-mono text-muted-foreground">{identifier.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <SheetFooter>
              {!ban.revokedAt && <AlertDialog>
                <AlertDialogTrigger render={<Button variant="outline" className="rounded-none text-destructive" />}>
                  <Trash2 className="size-4" /> Unban
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Revoke ban?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {ban.playerName} will be able to join the server again. This action will be logged.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="rounded-none"
                      onClick={() => {
                        deleteBan.mutate(ban.id);
                        toast.success(`${ban.playerName} unbanned`);
                        onOpenChange(false);
                      }}
                    >
                      Unban
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>}
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export default function BansPage() {
  const params = useParams<{ serverId: string }>();
  const { data: bans, isLoading } = useBans(params.serverId);
  const deleteBan = useDeleteBan(params.serverId);
  const [search, setSearch] = useState("");
  const [selectedBan, setSelectedBan] = useState<BanRecord | null>(null);

  const filtered = (bans ?? []).filter((b) =>
    `${b.playerName} ${b.reason ?? ""} ${b.detectionType}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Bans"
        description={`${bans?.length ?? 0} automatically issued bans`}
      />
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input placeholder="Search by player or reason…" className="rounded-none pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Player</TableHead>
                <TableHead>Detection</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Banned by</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Evidence</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((ban) => (
                <TableRow
                  key={ban.id}
                  className="cursor-pointer"
                  onClick={() => setSelectedBan(ban)}
                >
                  <TableCell className="font-medium">{ban.playerName}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="rounded-none">
                      {ban.detectionType}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-64 truncate text-muted-foreground">
                    {ban.reason ?? <span className="italic">Admins only</span>}
                  </TableCell>
                  <TableCell>{ban.revokedAt ? <span className="text-muted-foreground">Revoked</span> : ban.bannedBy}</TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(ban.bannedAt)}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {ban.evidenceUrl ? (
                      <a href={ban.evidenceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                        View <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    {!ban.revokedAt && <AlertDialog>
                      <AlertDialogTrigger render={<Button variant="ghost" size="icon-sm" className="rounded-none text-destructive" />}>
                        <Trash2 className="size-4" />
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Revoke ban?</AlertDialogTitle>
                          <AlertDialogDescription>
                            {ban.playerName} will be able to join the server again. This action will be logged.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            className="rounded-none"
                            onClick={() => {
                              deleteBan.mutate(ban.id);
                              toast.success(`${ban.playerName} unbanned`);
                            }}
                          >
                            Unban
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {filtered.length === 0 && (
            <p className="p-8 text-center text-sm text-muted-foreground">No bans found.</p>
          )}
        </div>
      )}

      <BanDetailSheet
        ban={selectedBan}
        onOpenChange={(open) => !open && setSelectedBan(null)}
        licenseId={params.serverId}
      />
    </div>
  );
}
