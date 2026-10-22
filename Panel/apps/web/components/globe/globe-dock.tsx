"use client";

import { ArrowLeft, Loader2, MapPin } from "lucide-react";

import { Flag } from "@/components/globe/flag";
import { GLASS } from "@/components/map3d/map-panels";
import { countryName } from "@/lib/globe/countries";
import { timeAgo } from "@/lib/globe/feed";
import { AREA_TEXT } from "@/lib/globe/tip";
import type { GlobePlayer } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Where the selected player joined from, as a tile for the player window. */
export function JoinedFromTile({ player, serverNow }: { player: GlobePlayer; serverNow: number }) {
  return (
    <div className="rounded-xl bg-white/6 px-3 py-2">
      <p className="flex items-center gap-1 text-[10px] tracking-wide text-white/50 uppercase">
        <MapPin className="size-3" /> Joined from
      </p>
      <p className="mt-0.5 flex items-center gap-2 truncate text-sm font-semibold">
        <Flag code={player.country} />
        {countryName(player.country)}
      </p>
      <p className="truncate text-[11px] text-white/50">
        {AREA_TEXT} · joined {timeAgo(serverNow, player.joinedAt)}
      </p>
    </div>
  );
}

function Shell({ player, badge, onBack, children }: { player: GlobePlayer; badge: string; onBack: () => void; children: React.ReactNode }) {
  return (
    <div className={cn(GLASS, "flex max-h-full w-full flex-col overflow-hidden")}>
      <div className="flex items-center gap-2 border-b border-white/10 px-2.5 py-2">
        <button type="button" onClick={onBack} aria-label="Back to the globe" className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs text-white/70 hover:bg-white/10 hover:text-white">
          <ArrowLeft className="size-3.5" /> Globe
        </button>
        <p className="min-w-0 flex-1 truncate text-center text-sm font-semibold">{player.name}</p>
        <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] tracking-wide text-white/70 uppercase">{badge}</span>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{children}</div>
    </div>
  );
}

/** A player who is no longer connected: only where they joined from, no live view and no actions. */
export function LeftPlayerDock({ player, serverNow, onBack }: { player: GlobePlayer; serverNow: number; onBack: () => void }) {
  return (
    <Shell player={player} badge="Left" onBack={onBack}>
      <JoinedFromTile player={player} serverNow={serverNow} />
      <p className="text-xs text-white/50">This player has left the server.</p>
    </Shell>
  );
}

/** A connected player whose live state has not reached the dashboard yet. */
export function WaitingPlayerDock({ player, serverNow, onBack }: { player: GlobePlayer; serverNow: number; onBack: () => void }) {
  return (
    <Shell player={player} badge="Online" onBack={onBack}>
      <JoinedFromTile player={player} serverNow={serverNow} />
      <p className="flex items-center gap-2 text-xs text-white/60">
        <Loader2 className="size-3.5 animate-spin" /> Waiting for the live state
      </p>
    </Shell>
  );
}
