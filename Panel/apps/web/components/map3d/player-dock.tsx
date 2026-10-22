"use client";

import { ArrowLeft, Check, Copy, Flame, Loader2, LocateFixed, Video, VideoOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { GLASS } from "@/components/map3d/map-panels";
import { PlayerFacts, STATUS_LABEL } from "@/components/map3d/player-facts";
import { StreamViewer } from "@/components/stream-viewer";
import { Button } from "@/components/ui/button";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { STATUS_COLOR } from "@/lib/map3d/player-layer";
import type { LivePlayerState } from "@/lib/types";
import { cn } from "@/lib/utils";

// A click on a dot opens a live capture on that player's own machine, so a quick run of clicks across
// several dots must not start one per dot: the stream starts once the selection has rested this long.
const STREAM_START_DELAY_MS = 700;

export function PlayerDock({
  licenseId,
  player,
  neighbours = [],
  hotspotRadius = 0,
  following = false,
  onFollow,
  onBack,
  onSelectOther,
  backLabel = "Players",
  extra,
  showCoordinates = true,
  className,
}: {
  licenseId: string;
  player: LivePlayerState;
  /** The other players in the same hotspot, empty when this one stands alone. */
  neighbours?: LivePlayerState[];
  hotspotRadius?: number;
  following?: boolean;
  /** Without it the Follow button is not shown (the Globe has no in-game camera to follow with). */
  onFollow?: (follow: boolean) => void;
  onBack: () => void;
  onSelectOther?: (id: number) => void;
  backLabel?: string;
  /** Extra tiles under the live view, above the player facts. */
  extra?: ReactNode;
  /** Hides the in-game coordinates bar. */
  showCoordinates?: boolean;
  className?: string;
}) {
  const [streamOn, setStreamOn] = useState(true);
  const [copied, setCopied] = useState(false);
  const identity = `${player.id}:${player.connectionEpoch}:${player.resourceBootId}`;
  const settled = useDebouncedValue(identity, STREAM_START_DELAY_MS);
  const streaming = streamOn && settled === identity;

  const coordinates = `${player.position.x.toFixed(1)}, ${player.position.y.toFixed(1)}, ${player.position.z.toFixed(1)}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(coordinates);
      setCopied(true);
      toast.success("Coordinates copied");
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  };

  return (
    <div className={cn(GLASS, "flex max-h-full w-[26rem] max-w-[calc(100vw-3rem)] flex-col overflow-hidden", className)}>
      <div className="flex items-center gap-2 border-b border-border px-2.5 py-2">
        <Button type="button" variant="ghost" size="xs" onClick={onBack} aria-label={`Back to ${backLabel.toLowerCase()}`}>
          <ArrowLeft /> {backLabel}
        </Button>
        <p className="min-w-0 flex-1 truncate text-center text-sm font-semibold">{player.name}</p>
        <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-[10px] uppercase tracking-wide" style={{ color: STATUS_COLOR[player.status] }}>
          {STATUS_LABEL[player.status]}
        </span>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <div className="space-y-2">
          {streaming ? (
            <StreamViewer
              key={identity}
              licenseId={licenseId}
              playerId={player.id}
              playerLicense={player.license}
              connectionEpoch={player.connectionEpoch}
              resourceBootId={player.resourceBootId}
              playerName={player.name}
              fps={player.fps}
              ping={player.ping}
            />
          ) : (
            <div className="flex aspect-video items-center justify-center rounded-lg border border-border bg-secondary text-sm text-muted-foreground">
              {streamOn ? (
                <span className="flex items-center gap-2">
                  <Loader2 className="size-4 animate-spin" /> Starting the live view
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <VideoOff className="size-4" /> Live view is off
                </span>
              )}
            </div>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setStreamOn((on) => !on)}>
              {streamOn ? <VideoOff /> : <Video />} {streamOn ? "Stop live view" : "Start live view"}
            </Button>
            {onFollow && (
              <Button type="button" variant={following ? "default" : "outline"} size="sm" className="flex-1" aria-pressed={following} onClick={() => onFollow(!following)}>
                <LocateFixed /> {following ? "Following" : "Follow"}
              </Button>
            )}
          </div>
        </div>

        {neighbours.length > 0 && onSelectOther && (
          <div className="rounded-lg border border-destructive/35 bg-destructive/10 p-2.5">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
              <Flame className="size-3.5" /> Hotspot: {neighbours.length + 1} players within {hotspotRadius} m
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {neighbours.map((other) => (
                <button
                  key={other.id}
                  type="button"
                  onClick={() => onSelectOther(other.id)}
                  className="rounded-md bg-secondary px-2.5 py-1 text-xs text-foreground ring-1 ring-border hover:bg-accent"
                >
                  {other.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {extra}

        <PlayerFacts player={player} />

        {showCoordinates && (
          <button
            type="button"
            onClick={copy}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-secondary px-3 py-2 text-left font-mono text-xs text-foreground hover:bg-accent"
            title="Copy the coordinates"
          >
            <span className="truncate">{coordinates}</span>
            {copied ? <Check className="size-3.5 shrink-0 text-emerald-400" /> : <Copy className="size-3.5 shrink-0 text-muted-foreground" />}
          </button>
        )}
      </div>
    </div>
  );
}
