"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Ban, Eye, EyeOff, Search } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { PageHeader } from "@/components/page-header";
import { LivePlayerStatusBadge } from "@/components/status-badge";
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
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/auth-client";
import { formatDate, formatPlaytime, formatRelative, maskIdentifier } from "@/lib/format";
import { formatGtaHash, formatGtaModelName, getGtaModel } from "@/lib/gta-models";
import type { LivePlayerState } from "@/lib/types";
import type { NativeWatchEntry } from "@/lib/use-live-channel";
import { usePlayers, useLivePlayers, useBanLivePlayer, useToggleNativeWatch, useNativeWatchFeed } from "@/lib/queries";

const banLivePlayerSchema = z.object({
  reason: z.string().trim().min(1, "Grund erforderlich").max(300, "Maximal 300 Zeichen"),
});

type BanLivePlayerForm = z.infer<typeof banLivePlayerSchema>;

function BanLivePlayerDialog({ licenseId, player }: { licenseId: string; player: LivePlayerState }) {
  const [open, setOpen] = useState(false);
  const banLivePlayer = useBanLivePlayer(licenseId);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<BanLivePlayerForm>({
    resolver: zodResolver(banLivePlayerSchema),
    defaultValues: { reason: "" },
  });

  const onSubmit = handleSubmit((data) => {
    banLivePlayer.mutate(
      { serverId: player.id, reason: data.reason.trim() },
      {
        onSuccess: () => {
          toast.success(`${player.name} gebannt`);
          setOpen(false);
          reset();
        },
        onError: () => toast.error("Bannen fehlgeschlagen"),
      }
    );
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" className="rounded-none text-destructive" />}>
        <Ban className="size-4" />
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={onSubmit} className="contents">
          <DialogHeader>
            <DialogTitle>{player.name} bannen</DialogTitle>
            <DialogDescription>
              Spieler wird sofort vom Server getrennt und für einen erneuten Join gesperrt.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>Grund</Label>
            <Textarea
              {...register("reason")}
              placeholder="z.B. Nutzung eines Cheat-Menüs (Video-Beweis liegt vor)"
              className="rounded-none"
            />
            {errors.reason && <p className="text-xs text-destructive">{errors.reason.message}</p>}
          </div>
          <DialogFooter>
            <Button type="submit" className="rounded-none" disabled={banLivePlayer.isPending}>
              {banLivePlayer.isPending ? "Wird gebannt…" : "Bannen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function formatNativeValue(value: boolean | number | string | null | undefined): string {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

// Wails-staff-only diagnostic action (see Wails/CLAUDE.md's native value watcher section) — never
// rendered for a non-admin session, see the `session?.user?.isAdmin` gate at the call site.
function NativeWatchToggleButton({
  licenseId,
  player,
  isWatching,
  onToggle,
}: {
  licenseId: string;
  player: LivePlayerState;
  isWatching: boolean;
  onToggle: (watching: boolean) => void;
}) {
  const toggleNativeWatch = useToggleNativeWatch(licenseId);

  function handleClick() {
    const nextEnabled = !isWatching;
    toggleNativeWatch.mutate(
      { serverId: player.id, enabled: nextEnabled },
      {
        onSuccess: () => onToggle(nextEnabled),
      }
    );
  }

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={`rounded-none ${isWatching ? "text-amber-500" : ""}`}
      disabled={toggleNativeWatch.isPending}
      onClick={handleClick}
      title={isWatching ? "Native-Beobachtung stoppen" : "Natives beobachten"}
    >
      {isWatching ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
    </Button>
  );
}

// Rolling live feed for the one player currently being watched from this page — see
// use-live-channel.ts's `player:nativeWatch` handler for how entries land in the
// ["native-watch", licenseId, serverId] cache this reads from.
function NativeWatchFeed({
  licenseId,
  serverId,
  playerName,
}: {
  licenseId: string;
  serverId: number;
  playerName: string;
}) {
  const { data: entries } = useNativeWatchFeed(licenseId, serverId);
  const mismatches = (entries ?? []).filter((entry) => entry.mismatch);
  const regular = (entries ?? []).filter((entry) => !entry.mismatch);

  function renderEntry(entry: NativeWatchEntry, key: string) {
    return (
      <div
        key={key}
        className={`flex items-center justify-between gap-3 border-b px-3 py-2 text-xs last:border-b-0 ${
          entry.mismatch ? "bg-destructive/10" : ""
        }`}
      >
        <div className="flex items-center gap-2">
          {entry.mismatch && (
            <Badge variant="outline" className="rounded-none border-destructive/50 text-destructive">
              Client/Server-Diskrepanz
            </Badge>
          )}
          <span className="font-mono font-medium">{entry.native}</span>
          <span className="text-muted-foreground">
            {formatNativeValue(entry.from)} → <span className="text-foreground">{formatNativeValue(entry.to)}</span>
          </span>
          {entry.mismatch && entry.mismatchDurationMs !== undefined && (
            <span className="text-destructive/80">seit {entry.mismatchDurationMs}ms</span>
          )}
        </div>
        <span className="shrink-0 text-muted-foreground/70 tabular-nums">{formatDate(entry.reportedAt)}</span>
      </div>
    );
  }

  return (
    <div className="border">
      <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-2">
        <p className="text-sm font-medium">Native-Beobachtung: {playerName}</p>
        <Badge variant="outline" className="rounded-none">
          {entries?.length ?? 0} Ereignisse
        </Badge>
      </div>
      <div className="max-h-80 overflow-y-auto">
        {mismatches.length === 0 && regular.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            Noch keine Werteänderungen empfangen…
          </p>
        ) : (
          <>
            {mismatches.map((entry, i) => renderEntry(entry, `mismatch-${i}-${entry.reportedAt}-${entry.native}`))}
            {regular.map((entry, i) => renderEntry(entry, `regular-${i}-${entry.reportedAt}-${entry.native}`))}
          </>
        )}
      </div>
    </div>
  );
}

export default function PlayersPage() {
  const params = useParams<{ serverId: string }>();
  const [search, setSearch] = useState("");
  const { data: players, isLoading } = usePlayers(params.serverId, search);
  const { data: livePlayers, isLoading: isLoadingLive } = useLivePlayers(params.serverId);
  const { data: session } = useSession();
  const isAdmin = session?.user?.isAdmin ?? false;

  // Wails-staff-only diagnostic (see Wails/CLAUDE.md) — nothing stops toggling more than one
  // player's native watch on the backend, but this page only ever tracks the one toggled from
  // here, matching the intended one-player-at-a-time workflow.
  const [watchedServerId, setWatchedServerId] = useState<number | null>(null);
  const watchedPlayer = livePlayers?.find((p) => p.id === watchedServerId);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Spieler" description={`${players?.length ?? 0} bekannte Spieler`} />

      <Tabs defaultValue="live">
        <TabsList className="rounded-none">
          <TabsTrigger value="live" className="rounded-none">
            Live {livePlayers && livePlayers.length > 0 ? `(${livePlayers.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="history" className="rounded-none">
            Verlauf
          </TabsTrigger>
        </TabsList>

        <TabsContent value="live" className="space-y-4 pt-4">
          {isLoadingLive ? (
            <Skeleton className="h-96 w-full" />
          ) : (
            <div className="border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Health</TableHead>
                    <TableHead>Speed</TableHead>
                    <TableHead>Waffe</TableHead>
                    <TableHead>Munition</TableHead>
                    <TableHead>Fahrzeug</TableHead>
                    <TableHead>Ping</TableHead>
                    <TableHead>Position</TableHead>
                    <TableHead className="text-right">Aktion</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {livePlayers?.map((player) => {
                    const weaponModel = getGtaModel(player.weapon, "weapons");
                    const vehicleModel = getGtaModel(player.vehicle?.model, "vehicles");
                    return (
                    <TableRow key={player.id}>
                      <TableCell className="font-medium">{player.name}</TableCell>
                      <TableCell>
                        <LivePlayerStatusBadge status={player.status} />
                      </TableCell>
                      <TableCell className="w-32">
                        <div className="flex items-center gap-2">
                          <Progress value={player.health} className="w-20" />
                          <span className="text-xs text-muted-foreground tabular-nums">{player.health}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground tabular-nums">
                        {player.speed !== undefined ? `${player.speed.toFixed(1)} m/s` : "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {player.weapon ? (
                          <div className="flex flex-col text-xs">
                            <span>{formatGtaModelName(weaponModel) ?? "Unbekannte Waffe"}</span>
                            <span className="font-mono text-[10px] text-muted-foreground/70">
                              Hash: {formatGtaHash(player.weapon)}
                            </span>
                          </div>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground tabular-nums">
                        {player.ammo !== undefined ? player.ammo : "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {player.vehicle ? (
                          <div className="flex flex-col text-xs">
                            <span>{formatGtaModelName(vehicleModel) ?? "Unbekanntes Fahrzeug"}</span>
                            {player.vehicle.model && (
                              <span className="font-mono text-[10px] text-muted-foreground/70">
                                Hash: {formatGtaHash(player.vehicle.model)}
                              </span>
                            )}
                            <span className="text-muted-foreground/70">
                              {player.vehicle.speed !== undefined ? `${player.vehicle.speed.toFixed(1)} m/s` : "—"}
                              {" · "}
                              {player.vehicle.health !== undefined ? `${player.vehicle.health} HP` : "—"}
                            </span>
                          </div>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground tabular-nums">{player.ping} ms</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {player.position.x.toFixed(0)}, {player.position.y.toFixed(0)}, {player.position.z.toFixed(0)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {isAdmin && (
                            <NativeWatchToggleButton
                              licenseId={params.serverId}
                              player={player}
                              isWatching={watchedServerId === player.id}
                              onToggle={(watching) => setWatchedServerId(watching ? player.id : null)}
                            />
                          )}
                          <BanLivePlayerDialog licenseId={params.serverId} player={player} />
                        </div>
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {livePlayers?.length === 0 && (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  Gerade niemand online, oder der Anticheat ist nicht verbunden.
                </p>
              )}
            </div>
          )}

          {isAdmin && watchedServerId !== null && (
            <NativeWatchFeed
              licenseId={params.serverId}
              serverId={watchedServerId}
              playerName={watchedPlayer?.name ?? "Getrennter Spieler"}
            />
          )}
        </TabsContent>

        <TabsContent value="history" className="space-y-4 pt-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              placeholder="Name, Steam/Discord/HWID/IP…"
              className="rounded-none pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {isLoading ? (
            <Skeleton className="h-96 w-full" />
          ) : (
            <div className="border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Steam</TableHead>
                    <TableHead>Spielzeit</TableHead>
                    <TableHead>Erster Join</TableHead>
                    <TableHead>Letzter Join</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {players?.map((player) => {
                    const steam = player.identifiers.find((i) => i.type === "STEAM");
                    return (
                      <TableRow key={player.id}>
                        <TableCell className="font-medium">{player.playerName}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {steam ? maskIdentifier(steam.value) : "–"}
                        </TableCell>
                        <TableCell>{formatPlaytime(player.playTimeMinutes)}</TableCell>
                        <TableCell className="text-muted-foreground">{formatDate(player.firstJoin)}</TableCell>
                        <TableCell className="text-muted-foreground">{formatRelative(player.lastJoin)}</TableCell>
                        <TableCell>
                          {player.isBanned ? (
                            <Badge variant="outline" className="rounded-none border-primary/50 text-primary">
                              Gebannt
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
                              Aktiv
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {players?.length === 0 && (
                <p className="p-8 text-center text-sm text-muted-foreground">Keine Spieler gefunden.</p>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
