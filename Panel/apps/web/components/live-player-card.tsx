"use client";

import { Car, Crosshair } from "lucide-react";

import { PlayerScreenshot } from "@/components/player-screenshot";
import { LivePlayerStatusBadge } from "@/components/status-badge";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import type { LivePlayerState, ScreenshotStamp } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * One connected player as a small tile, the way a stream looks on the Multistream page: the picture
 * on top with FPS, ping, status and name laid over it, the essentials underneath. Clicking it opens
 * the player's live view. `actions` sit beside the text, outside the clickable picture.
 */
export function LivePlayerCard({
  licenseId,
  player,
  stamp,
  screenshotsSupported,
  onOpen,
  actions,
}: {
  licenseId: string;
  player: LivePlayerState;
  stamp: ScreenshotStamp | undefined;
  screenshotsSupported: boolean;
  onOpen: () => void;
  actions?: React.ReactNode;
}) {
  const weapon = player.weapon ? formatGtaModelName(getGtaModel(player.weapon, "weapons")) : null;
  const vehicle = player.vehicle ? formatGtaModelName(getGtaModel(player.vehicle.model, "vehicles")) : null;
  const fps = typeof player.fps === "number" && Number.isFinite(player.fps) ? Math.round(player.fps) : null;

  return (
    <Card className="group/player gap-0 overflow-hidden p-0 transition-shadow hover:ring-primary/40">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open the live view of ${player.name}`}
        className="relative block aspect-video w-full bg-black/50 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
      >
        <PlayerScreenshot licenseId={licenseId} stamp={stamp} supported={screenshotsSupported} />
        <span className="absolute left-2 top-2 flex items-center gap-2 rounded-md border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] font-semibold tabular-nums backdrop-blur-sm">
          <span className="text-emerald-400">FPS {fps ?? "—"}</span>
          <span aria-hidden="true" className="h-3 w-px bg-white/15" />
          <span className="text-orange-400">Ping {player.ping} ms</span>
        </span>
        <span className="absolute right-2 top-2 rounded-full bg-black/60 backdrop-blur-sm">
          <LivePlayerStatusBadge status={player.status} />
        </span>
        <span className="absolute bottom-2 left-2 max-w-[calc(100%-6rem)] truncate rounded-md border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] font-medium shadow-sm backdrop-blur-sm">
          {player.name}
        </span>
      </button>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button type="button" onClick={onOpen} tabIndex={-1} aria-hidden="true" className="min-w-0 flex-1 space-y-1.5 text-left">
          <span className="flex items-center gap-2">
            <Progress value={player.health} className="h-1.5 flex-1" />
            <span className="w-7 text-right text-[11px] tabular-nums text-muted-foreground">{Math.round(player.health)}</span>
          </span>
          <span className={cn("flex items-center gap-1.5 truncate text-xs text-muted-foreground")}>
            {player.vehicle ? <Car className="size-3.5 shrink-0" /> : <Crosshair className="size-3.5 shrink-0" />}
            <span className="truncate">{player.vehicle ? (vehicle ?? "Vehicle") : (weapon ?? "Unarmed")}</span>
          </span>
        </button>
        {actions && <div className="flex shrink-0 items-center">{actions}</div>}
      </div>
    </Card>
  );
}
