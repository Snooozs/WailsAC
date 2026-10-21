"use client";

import { Ban, Eye, EyeOff, LayoutGrid, List, Search } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { LivePlayerCard } from "@/components/live-player-card";
import { PageHeader } from "@/components/page-header";
import { PlayerViewDialog } from "@/components/player-view-dialog";
import { stampFor } from "@/components/player-screenshot";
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
import { useScreenshotLease } from "@/hooks/use-screenshot-lease";
import { useSession } from "@/lib/auth-client";
import { formatDate, formatPlaytime, formatRelative, maskIdentifier } from "@/lib/format";
import { formatGtaHash, formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import { SCREENSHOT_INTERVAL_MS, supportsScreenshots, type LivePlayerState } from "@/lib/types";
import type { NativeWatchEntry } from "@/lib/use-live-channel";
import {
  usePlayers,
  useLivePlayers,
  useLicenseCounts,
  useBanLivePlayer,
  useServerInfo,
  useScreenshotStamps,
  useToggleNativeWatch,
  useNativeWatchFeed,
} from "@/lib/queries";

type BanLivePlayerForm = { reason: string };

// Plain react-hook-form rules instead of a zod schema: this one field was the only zod user in the
// panel and pulled ~75 KB gz into the players page.
function validateBanReason(value: string) {
  const reason = value.trim();
  if (reason.length < 1) return "A reason is required";
  if (reason.length > 300) return "Maximum 300 characters";
  return true;
}

function BanLivePlayerDialog({ licenseId, player }: { licenseId: string; player: LivePlayerState }) {
  const [open, setOpen] = useState(false);
  const banLivePlayer = useBanLivePlayer(licenseId);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<BanLivePlayerForm>({
    defaultValues: { reason: "" },
  });

  const onSubmit = handleSubmit((data) => {
    banLivePlayer.mutate(
      {
        serverId: player.id,
        playerLicense: player.license,
        connectionEpoch: player.connectionEpoch,
        resourceBootId: player.resourceBootId,
        reason: data.reason.trim(),
      },
      {
        onSuccess: () => {
          toast.success(`${player.name} banned`);
          setOpen(false);
          reset();
        },
        onError: () => toast.error("Ban failed"),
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
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" className="text-destructive" />}>
        <Ban className="size-4" />
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={onSubmit} className="contents">
          <DialogHeader>
            <DialogTitle>Ban {player.name}</DialogTitle>
            <DialogDescription>
              The player will be disconnected immediately and blocked from rejoining.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>Reason</Label>
            <Textarea
              {...register("reason", { validate: validateBanReason })}
              placeholder="e.g. using a cheat menu (video evidence available)"
            />
            {errors.reason && <p className="text-xs text-destructive">{errors.reason.message}</p>}
          </div>
          <DialogFooter>
            <Button type="submit" disabled={banLivePlayer.isPending}>
              {banLivePlayer.isPending ? "Banning…" : "Ban"}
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
      {
        serverId: player.id,
        playerLicense: player.license,
        connectionEpoch: player.connectionEpoch,
        resourceBootId: player.resourceBootId,
        enabled: nextEnabled,
      },
      {
        onSuccess: () => onToggle(nextEnabled),
      }
    );
  }

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={`${isWatching ? "text-amber-500" : ""}`}
      disabled={toggleNativeWatch.isPending}
      onClick={handleClick}
      title={isWatching ? "Stop native monitoring" : "Monitor natives"}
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
            <Badge variant="outline" className="border-destructive/50 text-destructive">
              Client/server discrepancy
            </Badge>
          )}
          <span className="font-mono font-medium">{entry.native}</span>
          <span className="text-muted-foreground">
            {formatNativeValue(entry.from)} → <span className="text-foreground">{formatNativeValue(entry.to)}</span>
          </span>
          {entry.mismatch && entry.mismatchDurationMs !== undefined && (
            <span className="text-destructive/80">for {entry.mismatchDurationMs}ms</span>
          )}
        </div>
        <span className="shrink-0 text-muted-foreground/70 tabular-nums">{formatDate(entry.reportedAt)}</span>
      </div>
    );
  }

  return (
    <div className="border">
      <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-2">
        <p className="text-sm font-medium">Native monitoring: {playerName}</p>
        <Badge variant="outline">
          {entries?.length ?? 0} events
        </Badge>
      </div>
      <div className="max-h-80 overflow-y-auto">
        {mismatches.length === 0 && regular.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            No value changes received yet…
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

// Mirrors PLAYER_LIST_DEFAULT_LIMIT in apps/server/src/routes/players.ts.
const PLAYER_LIST_LIMIT = 500;

export default function PlayersPage() {
  const params = useParams<{ serverId: string }>();
  const [search, setSearch] = useState("");
  const { data: players, isLoading } = usePlayers(params.serverId, search);
  const { data: counts } = useLicenseCounts(params.serverId);
  const searching = search.trim().length > 0;
  const knownPlayers = searching ? players?.length : (counts?.knownPlayers ?? players?.length);
  const listIsTruncated = players !== undefined && players.length >= PLAYER_LIST_LIMIT
    && (searching || (counts?.knownPlayers ?? 0) > players.length);
  const { data: livePlayers, isLoading: isLoadingLive } = useLivePlayers(params.serverId);
  const { data: session } = useSession();
  const isAdmin = session?.user?.isAdmin ?? false;

  const [tab, setTab] = useState<"live" | "history">("live");
  const [viewMode, setViewMode] = useState<"cards" | "list">("cards");
  const [openPlayerId, setOpenPlayerId] = useState<number | null>(null);
  const { data: serverInfo } = useServerInfo(params.serverId);
  const screenshotsSupported = supportsScreenshots(serverInfo?.version);
  const liveTabActive = tab === "live";
  useScreenshotLease(params.serverId, screenshotsSupported && liveTabActive && serverInfo?.isOnline === true);
  const { data: screenshotStamps } = useScreenshotStamps(params.serverId, liveTabActive && screenshotsSupported);
  const openPlayer = openPlayerId === null ? null : (livePlayers?.find((player) => player.id === openPlayerId) ?? null);

  // Wails-staff-only diagnostic (see Wails/CLAUDE.md) — nothing stops toggling more than one
  // player's native watch on the backend, but this page only ever tracks the one toggled from
  // here, matching the intended one-player-at-a-time workflow.
  const [watchedServerId, setWatchedServerId] = useState<number | null>(null);
  const watchedPlayer = livePlayers?.find((p) => p.id === watchedServerId);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Players" description={`${knownPlayers ?? 0} known players`} />

      <Tabs value={tab} onValueChange={(value) => setTab(value === "history" ? "history" : "live")}>
        <TabsList>
          <TabsTrigger value="live">
            Live {livePlayers && livePlayers.length > 0 ? `(${livePlayers.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="history">
            History
          </TabsTrigger>
        </TabsList>

        <TabsContent value="live" className="space-y-4 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {screenshotsSupported
                ? `A screenshot of every player is taken every ${SCREENSHOT_INTERVAL_MS / 1000} seconds while this page is open.`
                : serverInfo?.isOnline
                  ? "Screenshots need a newer Wails version on this server."
                  : "Screenshots appear while the server is online."}
            </p>
            <div role="group" aria-label="View" className="flex rounded-lg border p-0.5">
              {([
                { mode: "cards", label: "Cards", icon: LayoutGrid },
                { mode: "list", label: "List", icon: List },
              ] as const).map(({ mode, label, icon: Icon }) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={
                    "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors " +
                    (viewMode === mode ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")
                  }
                >
                  <Icon className="size-3.5" /> {label}
                </button>
              ))}
            </div>
          </div>

          {isLoadingLive ? (
            <Skeleton className="h-96 w-full" />
          ) : viewMode === "cards" ? (
            livePlayers && livePlayers.length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {livePlayers.map((player) => (
                  <LivePlayerCard
                    key={`${player.id}:${player.connectionEpoch}:${player.resourceBootId}`}
                    licenseId={params.serverId}
                    player={player}
                    stamp={stampFor(screenshotStamps, player)}
                    screenshotsSupported={screenshotsSupported}
                    onOpen={() => setOpenPlayerId(player.id)}
                    actions={
                      <>
                        {isAdmin && (
                          <NativeWatchToggleButton
                            licenseId={params.serverId}
                            player={player}
                            isWatching={watchedServerId === player.id}
                            onToggle={(watching) => setWatchedServerId(watching ? player.id : null)}
                          />
                        )}
                        <BanLivePlayerDialog licenseId={params.serverId} player={player} />
                      </>
                    }
                  />
                ))}
              </div>
            ) : (
              <p className="border p-8 text-center text-sm text-muted-foreground">
                Nobody is online right now, or the anticheat is disconnected.
              </p>
            )
          ) : (
            <div className="border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Health</TableHead>
                    <TableHead>Speed</TableHead>
                    <TableHead>Weapon</TableHead>
                    <TableHead>Ammo</TableHead>
                    <TableHead>Vehicle</TableHead>
                    <TableHead>Ping</TableHead>
                    <TableHead>Position</TableHead>
                    <TableHead className="text-right">Action</TableHead>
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
                            <span>{formatGtaModelName(weaponModel) ?? "Unknown weapon"}</span>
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
                            <span>{formatGtaModelName(vehicleModel) ?? "Unknown vehicle"}</span>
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
                  Nobody is online right now, or the anticheat is disconnected.
                </p>
              )}
            </div>
          )}

          {isAdmin && watchedServerId !== null && (
            <NativeWatchFeed
              licenseId={params.serverId}
              serverId={watchedServerId}
              playerName={watchedPlayer?.name ?? "Disconnected player"}
            />
          )}
        </TabsContent>

        <TabsContent value="history" className="space-y-4 pt-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              placeholder="Name, Steam/Discord/HWID/IP…"
              className="pl-8"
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
                    <TableHead>Playtime</TableHead>
                    <TableHead>First joined</TableHead>
                    <TableHead>Last joined</TableHead>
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
                            <Badge variant="outline" className="border-primary/50 text-primary">
                              Banned
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="border-emerald-500/40 text-emerald-500">
                              Active
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {players?.length === 0 && (
                <p className="p-8 text-center text-sm text-muted-foreground">No players found.</p>
              )}
              {listIsTruncated && (
                <p className="border-t p-3 text-center text-xs text-muted-foreground">
                  {searching
                    ? `Showing the first ${players?.length} matches. Narrow the search to see others.`
                    : `Showing the ${players?.length} most recent players. Search by name or identifier to find others.`}
                </p>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>

      <PlayerViewDialog
        licenseId={params.serverId}
        playerId={openPlayerId}
        players={livePlayers ?? []}
        stamp={openPlayer ? stampFor(screenshotStamps, openPlayer) : undefined}
        screenshotsSupported={screenshotsSupported}
        onClose={() => setOpenPlayerId(null)}
      />
    </div>
  );
}
