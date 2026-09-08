"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { formatPlaytime } from "@/lib/format";
import { useLivePlayerStats } from "@/lib/queries";

type StreamStatsTarget = {
  id: number;
  license: string;
  connectionEpoch: number;
  resourceBootId: string;
  name: string;
};

const banDateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function StreamPlayerStats({
  licenseId,
  player,
  boundary,
}: {
  licenseId: string;
  player: StreamStatsTarget;
  boundary?: HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const stats = useLivePlayerStats(
    licenseId,
    {
      serverId: player.id,
      playerLicense: player.license,
      connectionEpoch: player.connectionEpoch,
      resourceBootId: player.resourceBootId,
    },
    open
  );
  const isPotentialThreat = (stats.data?.globalBanCount ?? 0) > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-5 rounded-none border border-white/10 bg-black/35 font-mono text-xs text-foreground shadow-sm backdrop-blur-md hover:bg-white/10"
            aria-label={`View stats for ${player.name}`}
            title={`View stats for ${player.name}`}
          />
        }
      >
        ?
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={6}
        collisionBoundary={boundary ?? undefined}
        collisionPadding={8}
        className="@container max-h-(--available-height) w-[30rem] max-w-(--available-width) overflow-y-auto overscroll-contain rounded-none border-border bg-background/80 p-3 backdrop-blur-md *:shrink-0"
      >
        <PopoverHeader>
          <PopoverTitle className="truncate">{player.name}</PopoverTitle>
          <PopoverDescription>Player stats</PopoverDescription>
        </PopoverHeader>

        {stats.isLoading ? (
          <div className="space-y-2" aria-label="Loading player stats">
            <Skeleton className="h-12 rounded-none" />
            <Skeleton className="h-20 rounded-none" />
          </div>
        ) : stats.isError || !stats.data ? (
          <p className="border border-destructive/30 p-2 text-xs text-destructive">
            Player stats are currently unavailable.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 border @[24rem]:grid-cols-3">
              <div className="border-b p-2 @[24rem]:border-b-0 @[24rem]:border-r">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Global Wails bans</p>
                <p className="mt-1 inline-flex min-w-8 items-center justify-center border px-2 py-1 text-lg font-semibold tabular-nums">
                  {stats.data.globalBanCount}
                </p>
              </div>
              <div className="border-b p-2 @[24rem]:border-b-0 @[24rem]:border-r">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Playtime here</p>
                <p className="mt-1 inline-flex items-center border px-2 py-1 text-lg font-semibold tabular-nums">
                  {formatPlaytime(Math.floor(stats.data.playTimeSeconds / 60))}
                </p>
              </div>
              <div className="p-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Player status</p>
                <p
                  className={
                    isPotentialThreat
                      ? "mt-1 inline-flex items-center border border-red-500/50 bg-red-500/10 px-2 py-1 text-xs font-semibold text-red-400"
                      : "mt-1 inline-flex items-center border border-emerald-500/50 bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-400"
                  }
                >
                  {isPotentialThreat ? "Potential Threat" : "Safe Player"}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Ban reasons</p>
              {stats.data.recentBans.length === 0 ? (
                <p className="border p-2 text-xs text-muted-foreground">No Wails bans found.</p>
              ) : (
                <div className="max-h-40 divide-y overflow-y-auto border">
                  {stats.data.recentBans.map((ban, index) => (
                    <div key={`${ban.bannedAt}:${index}`} className="flex flex-col items-start justify-between gap-2 p-2 text-xs @[24rem]:flex-row">
                      <span className="min-w-0 max-w-full break-words">{ban.reason}</span>
                      <span
                        className={
                          ban.active
                            ? "shrink-0 whitespace-nowrap text-red-400"
                            : "shrink-0 whitespace-nowrap text-muted-foreground"
                        }
                      >
                        {ban.active ? "Active" : "Past"} · {banDateFormatter.format(new Date(ban.bannedAt))}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
