"use client";

import { useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { Search } from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { StreamViewer } from "@/components/stream-viewer";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useLivePlayers } from "@/lib/queries";
import type { LivePlayerState } from "@/lib/types";

// Every stream is its own RTCPeerConnection sent directly from that player's client - unbounded
// concurrent streams would let staff accidentally hammer a single FiveM server with dozens of
// simultaneous WebRTC captures. 16 is a generous "watch a whole raid team" ceiling, not a
// technical limit from the transport itself.
const MAX_STREAMS = 16;

// Column count scales with how many streams are actually open, not a single fixed grid - a lone
// stream gets the full page (see StreamViewer's `large` prop), a handful stay large and legible,
// and only a full 16-up wall drops to the densest layout.
function streamGridClassName(count: number): string {
  if (count <= 2) return "grid grid-cols-1 gap-3 sm:grid-cols-2";
  if (count <= 4) return "grid grid-cols-1 gap-3 sm:grid-cols-2";
  if (count <= 6) return "grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3";
  if (count <= 9) return "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3";
  return "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";
}

/** Keep the same keyed StreamViewer subtree while the selection grows or shrinks. Switching
 * between a bare single viewer and a separate grid used to unmount the existing peer connection
 * whenever a second player was selected, which made every active stream renegotiate. */
export function ActiveStreamGrid({
  licenseId,
  players,
}: {
  licenseId: string;
  players: LivePlayerState[];
}) {
  const single = players.length === 1;
  return (
    <div className={single ? "block" : streamGridClassName(players.length)}>
      {players.map((player) => (
        <StreamViewer
          key={`${player.id}:${player.connectionEpoch}:${player.resourceBootId}`}
          licenseId={licenseId}
          playerId={player.id}
          playerLicense={player.license}
          connectionEpoch={player.connectionEpoch}
          resourceBootId={player.resourceBootId}
          playerName={player.name}
          fps={player.fps}
          ping={player.ping}
          large={single}
        />
      ))}
    </div>
  );
}

export default function MultistreamPage() {
  const params = useParams<{ serverId: string }>();
  const { data: players, isLoading } = useLivePlayers(params.serverId);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");

  const filteredPlayers = useMemo(() => {
    if (!players) return [];
    const query = search.trim().toLowerCase();
    if (!query) return players;
    return players.filter((player) => player.name.toLowerCase().includes(query));
  }, [players, search]);

  const selectedPlayers = useMemo(() => {
    if (!players) return [];
    const byId = new Map(players.map((player) => [player.id, player] as const));
    return [...selected]
      .map((id) => byId.get(id))
      .filter((player): player is LivePlayerState => player !== undefined);
  }, [selected, players]);

  function toggle(playerId: number) {
    setSelected((prev) => {
      if (prev.has(playerId)) {
        const next = new Set(prev);
        next.delete(playerId);
        return next;
      }
      if (prev.size >= MAX_STREAMS) {
        toast.error(`Only ${MAX_STREAMS} streams can run at once - close one first.`);
        return prev;
      }
      const next = new Set(prev);
      next.add(playerId);
      return next;
    });
  }

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Multistream" description="Watch selected players' live cameras" />

      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="min-w-0 flex-1">
          {selectedPlayers.length === 0 ? (
            <div className="flex h-64 items-center justify-center border text-sm text-muted-foreground">
              Select a player on the right to start watching.
            </div>
          ) : (
            <ActiveStreamGrid licenseId={params.serverId} players={selectedPlayers} />
          )}
        </div>

        <div className="flex w-full shrink-0 flex-col gap-3 lg:w-72">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              placeholder="Search players…"
              className="rounded-none pl-8"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>

          <p className="text-xs text-muted-foreground">
            {selected.size} / {MAX_STREAMS} streams selected
          </p>

          <div className="flex max-h-[60vh] flex-col gap-0.5 overflow-y-auto border p-1 lg:max-h-[calc(100vh-18rem)]">
            {isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : !players || players.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">
                No one is online right now, or the anti-cheat is disconnected.
              </p>
            ) : filteredPlayers.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">No players match your search.</p>
            ) : (
              filteredPlayers.map((player) => {
                const isSelected = selected.has(player.id);
                const disabled = !isSelected && selected.size >= MAX_STREAMS;
                return (
                  <label
                    key={player.id}
                    className={
                      "flex items-center gap-2 px-2 py-1.5 text-sm " +
                      (disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-muted/50")
                    }
                  >
                    <Checkbox checked={isSelected} disabled={disabled} onCheckedChange={() => toggle(player.id)} />
                    <span className="truncate font-normal">{player.name}</span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        Streams are sent directly from the client over WebRTC. Max {MAX_STREAMS} simultaneous streams.
      </p>
    </div>
  );
}
