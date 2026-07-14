"use client";

import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { StreamViewer } from "@/components/stream-viewer";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useLivePlayers } from "@/lib/queries";

export default function MultistreamPage() {
  const params = useParams<{ serverId: string }>();
  const { data: players, isLoading } = useLivePlayers(params.serverId);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  function toggle(playerId: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(playerId)) next.delete(playerId);
      else next.add(playerId);
      return next;
    });
  }

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Multistream" description="Live-Kameras ausgewählter Spieler beobachten" />

      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : !players || players.length === 0 ? (
        <p className="text-sm text-muted-foreground">Gerade niemand online, oder der Anticheat ist nicht verbunden.</p>
      ) : (
        <div className="flex flex-wrap gap-4 border p-3">
          {players.map((player) => (
            <div key={player.id} className="flex items-center gap-2">
              <Checkbox
                id={`player-${player.id}`}
                checked={selected.has(player.id)}
                onCheckedChange={() => toggle(player.id)}
              />
              <Label htmlFor={`player-${player.id}`} className="font-normal">
                {player.name}
              </Label>
            </div>
          ))}
        </div>
      )}

      {selected.size > 0 && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {[...selected].map((playerId) => {
            const player = players?.find((p) => p.id === playerId);
            if (!player) return null;
            return <StreamViewer key={playerId} licenseId={params.serverId} playerId={playerId} playerName={player.name} />;
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Spieler oben anhaken, um deren Live-Kamera anzufordern — Streams laufen per WebRTC direkt vom Client.
      </p>
    </div>
  );
}
