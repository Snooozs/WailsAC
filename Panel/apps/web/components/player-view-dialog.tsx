"use client";

import { UserX } from "lucide-react";
import dynamic from "next/dynamic";

import { PlayerFacts, STATUS_LABEL } from "@/components/map3d/player-facts";
import { PlayerScreenshot } from "@/components/player-screenshot";
import { StreamViewer } from "@/components/stream-viewer";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { LivePlayerState, ScreenshotStamp } from "@/lib/types";

// three.js loads only when a player view is opened.
const LiveMap3D = dynamic(() => import("@/components/map3d/live-map-3d").then((module) => module.LiveMap3D), {
  ssr: false,
  loading: () => <div className="size-full animate-pulse rounded-2xl border bg-card/40" />,
});

/**
 * One player's live view: the stream and the player's facts on one side, the 3D map following the
 * player on the other. The roster is passed whole so the map shows the other players around them.
 */
export function PlayerViewDialog({
  licenseId,
  playerId,
  players,
  stamp,
  screenshotsSupported,
  onClose,
}: {
  licenseId: string;
  playerId: number | null;
  players: LivePlayerState[];
  stamp: ScreenshotStamp | undefined;
  screenshotsSupported: boolean;
  onClose: () => void;
}) {
  const player = playerId === null ? null : (players.find((entry) => entry.id === playerId) ?? null);

  return (
    <Dialog open={playerId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[92svh] w-[96vw] max-w-[96vw] flex-col gap-3 p-3 sm:max-w-[96vw]">
        <DialogHeader className="pr-10">
          <DialogTitle className="flex items-center gap-2">
            {player?.name ?? "Player"}
            {player && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{STATUS_LABEL[player.status]}</span>
            )}
          </DialogTitle>
          <DialogDescription>Live view and position</DialogDescription>
        </DialogHeader>

        {!player ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <UserX className="size-8" />
            <p className="text-sm">This player is no longer connected.</p>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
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
              />
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
                <div className="relative aspect-video overflow-hidden rounded-xl border bg-black/50">
                  <PlayerScreenshot licenseId={licenseId} stamp={stamp} supported={screenshotsSupported} />
                </div>
                <PlayerFacts player={player} />
              </div>
            </div>
            <div className="min-h-[320px] lg:min-h-0">
              <LiveMap3D licenseId={licenseId} players={players} focusPlayerId={player.id} compact />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
