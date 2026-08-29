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

export function StreamPlayerStats({
  licenseId,
  player,
}: {
  licenseId: string;
  player: StreamStatsTarget;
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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rounded-none border border-white/10 bg-black/55 font-mono text-xs text-foreground shadow-sm backdrop-blur-sm hover:bg-white/10"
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
        className="w-80 max-w-[calc(100vw_-_2rem)] rounded-none border-border bg-background/95 p-3 backdrop-blur-sm"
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
            <div className="grid grid-cols-2 border">
              <div className="border-r p-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Global Wails bans</p>
                <p className="mt-1 text-lg font-semibold tabular-nums">{stats.data.globalBanCount}</p>
              </div>
              <div className="p-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Playtime here</p>
                <p className="mt-1 text-lg font-semibold tabular-nums">
                  {formatPlaytime(Math.floor(stats.data.playTimeSeconds / 60))}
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
                    <div key={`${ban.bannedAt}:${index}`} className="flex items-start justify-between gap-2 p-2 text-xs">
                      <span className="min-w-0 break-words">{ban.reason}</span>
                      <span className={ban.active ? "shrink-0 text-red-400" : "shrink-0 text-muted-foreground"}>
                        {ban.active ? "Active" : "Past"}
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
