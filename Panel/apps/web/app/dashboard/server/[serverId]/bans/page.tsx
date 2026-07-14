"use client";

import { ExternalLink, Plus, Search, Trash2 } from "lucide-react";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatDate } from "@/lib/format";
import { useBans, useCreateBan, useDeleteBan, usePlayers } from "@/lib/queries";

function CreateBanDialog({ licenseId }: { licenseId: string }) {
  const [open, setOpen] = useState(false);
  const [playerId, setPlayerId] = useState("");
  const [reason, setReason] = useState("");
  const { data: players } = usePlayers(licenseId);
  const createBan = useCreateBan(licenseId);

  const activePlayers = useMemo(() => (players ?? []).filter((p) => !p.isBanned), [players]);

  function handleSubmit() {
    if (!playerId || !reason.trim()) return;
    createBan.mutate(
      { playerId, reason },
      {
        onSuccess: () => {
          toast.success("Spieler gebannt");
          setOpen(false);
          setPlayerId("");
          setReason("");
        },
      }
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button className="rounded-none" />}>
        <Plus className="size-4" /> Manuell bannen
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Spieler bannen</DialogTitle>
          <DialogDescription>Manueller Ban außerhalb der automatischen Detection.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Spieler</Label>
            <Select value={playerId} onValueChange={(value) => setPlayerId(value ?? "")}>
              <SelectTrigger className="w-full rounded-none">
                <SelectValue placeholder="Spieler auswählen" />
              </SelectTrigger>
              <SelectContent>
                {activePlayers.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.playerName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Grund</Label>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="z.B. Nutzung eines Cheat-Menüs (Video-Beweis liegt vor)" />
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleSubmit} disabled={createBan.isPending || !playerId || !reason.trim()} className="rounded-none">
            {createBan.isPending ? "Wird gebannt…" : "Bannen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function BansPage() {
  const params = useParams<{ serverId: string }>();
  const { data: bans, isLoading } = useBans(params.serverId);
  const deleteBan = useDeleteBan(params.serverId);
  const [search, setSearch] = useState("");

  const filtered = (bans ?? []).filter((b) =>
    `${b.playerName} ${b.reason} ${b.detectionType}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Bans"
        description={`${bans?.length ?? 0} aktive Bans`}
        actions={<CreateBanDialog licenseId={params.serverId} />}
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
                <TableRow key={ban.id}>
                  <TableCell className="font-medium">{ban.playerName}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="rounded-none">
                      {ban.detectionType}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-64 truncate text-muted-foreground">{ban.reason}</TableCell>
                  <TableCell>{ban.bannedBy}</TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(ban.bannedAt)}</TableCell>
                  <TableCell>
                    {ban.evidenceUrl ? (
                      <a href={ban.evidenceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                        Ansehen <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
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
    </div>
  );
}
