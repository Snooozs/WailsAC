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
              <SheetDescription>Automatischer Ban-Receipt</SheetDescription>
            </SheetHeader>
            <div className="space-y-4 overflow-y-auto px-4 pb-4">
              <section className="space-y-3 border bg-muted/30 p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Ban-Receipt</p>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Ban-ID</p>
                  <p className="break-all font-mono text-xs">{ban.id}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Regelversion</p>
                  <p className="font-mono text-xs">{ban.ruleVersion ?? "Nicht übermittelt"}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Evidenz-Hash (SHA-256)</p>
                  <p className="break-all font-mono text-xs">{ban.evidenceHash ?? "Keine Evidenz gespeichert"}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Einsprüche</p>
                  {ban.appealDiscordUrl ? (
                    <a
                      href={ban.appealDiscordUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                    >
                      Discord des Servers <ExternalLink className="size-3" />
                    </a>
                  ) : (
                    <p className="text-sm text-muted-foreground">Kein Server-Discord hinterlegt.</p>
                  )}
                  <p className="text-xs text-muted-foreground">Wails bearbeitet keine Einsprüche.</p>
                </div>
              </section>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Detection</p>
                <Badge variant="outline" className="rounded-none">
                  {ban.detectionType}
                </Badge>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Grund</p>
                <p className="text-sm">{ban.reason}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Gebannt von</p>
                <p className="text-sm">{ban.bannedBy}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Datum</p>
                <p className="text-sm">{formatDate(ban.bannedAt)}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Beweis</p>
                {ban.evidenceUrl ? (
                  <a
                    href={ban.evidenceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                  >
                    Ansehen <ExternalLink className="size-3" />
                  </a>
                ) : (
                  <p className="text-sm text-muted-foreground">–</p>
                )}
              </div>
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Identifiers</p>
                {ban.identifiers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Keine Identifier gespeichert.</p>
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
              <AlertDialog>
                <AlertDialogTrigger render={<Button variant="outline" className="rounded-none text-destructive" />}>
                  <Trash2 className="size-4" /> Entbannen
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Ban aufheben?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {ban.playerName} kann danach wieder auf den Server joinen. Diese Aktion wird protokolliert.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="rounded-none">Abbrechen</AlertDialogCancel>
                    <AlertDialogAction
                      className="rounded-none"
                      onClick={() => {
                        deleteBan.mutate(ban.id);
                        toast.success(`${ban.playerName} entbannt`);
                        onOpenChange(false);
                      }}
                    >
                      Entbannen
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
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
    `${b.playerName} ${b.reason} ${b.detectionType}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Bans"
        description={`${bans?.length ?? 0} automatisch erstellte Bans`}
      />
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input placeholder="Nach Spieler oder Grund suchen…" className="rounded-none pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Spieler</TableHead>
                <TableHead>Detection</TableHead>
                <TableHead>Grund</TableHead>
                <TableHead>Gebannt von</TableHead>
                <TableHead>Datum</TableHead>
                <TableHead>Beweis</TableHead>
                <TableHead className="text-right">Aktion</TableHead>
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
                  <TableCell className="max-w-64 truncate text-muted-foreground">{ban.reason}</TableCell>
                  <TableCell>{ban.bannedBy}</TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(ban.bannedAt)}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {ban.evidenceUrl ? (
                      <a href={ban.evidenceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                        Ansehen <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    <AlertDialog>
                      <AlertDialogTrigger render={<Button variant="ghost" size="icon-sm" className="rounded-none text-destructive" />}>
                        <Trash2 className="size-4" />
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Ban aufheben?</AlertDialogTitle>
                          <AlertDialogDescription>
                            {ban.playerName} kann danach wieder auf den Server joinen. Diese Aktion wird protokolliert.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="rounded-none">Abbrechen</AlertDialogCancel>
                          <AlertDialogAction
                            className="rounded-none"
                            onClick={() => {
                              deleteBan.mutate(ban.id);
                              toast.success(`${ban.playerName} entbannt`);
                            }}
                          >
                            Entbannen
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {filtered.length === 0 && (
            <p className="p-8 text-center text-sm text-muted-foreground">Keine Bans gefunden.</p>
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
