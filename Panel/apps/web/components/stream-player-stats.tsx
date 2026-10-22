"use client";

import { Pencil } from "lucide-react";
import { useState, type RefObject } from "react";
import { toast } from "sonner";

import { Flag } from "@/components/globe/flag";
import { PlayerNoteEditor, PlayerNoteList } from "@/components/player-notes";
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
import { ApiError } from "@/lib/api/client";
import { formatPlaytime } from "@/lib/format";
import { countryName } from "@/lib/globe/countries";
import { useDeletePlayerNote, useLivePlayerStats, useSavePlayerNote } from "@/lib/queries";
import { LIVE_PLAYER_BAN_LIST_LIMIT } from "@/lib/types";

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

const SECTION_LABEL = "text-[10px] uppercase tracking-wide text-muted-foreground";

function noteErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (typeof error.body?.message === "string") return error.body.message;
    if (error.status === 429) return "Too many notes in a short time. Try again in a few minutes.";
    if (error.status === 409) return "This player is no longer connected.";
  }
  return "The note could not be saved.";
}

export function StreamPlayerStats({
  licenseId,
  player,
  anchorRef,
}: {
  licenseId: string;
  player: StreamStatsTarget;
  /** Element the popover opens below instead of the trigger, so it never covers the live view. */
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [showBans, setShowBans] = useState(false);
  const [editing, setEditing] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const target = {
    serverId: player.id,
    playerLicense: player.license,
    connectionEpoch: player.connectionEpoch,
    resourceBootId: player.resourceBootId,
  };
  const stats = useLivePlayerStats(licenseId, target, open);
  const saveNote = useSavePlayerNote(licenseId);
  const deleteNote = useDeletePlayerNote(licenseId);
  const isPotentialThreat = (stats.data?.globalBanCount ?? 0) > 0;
  const notes = stats.data?.notes ?? [];
  const ownNote = notes.find((note) => note.own);
  const listedNotes = editing ? notes.filter((note) => !note.own) : notes;
  const canEditNote = stats.data?.canEditNote ?? false;
  const notePending = saveNote.isPending || deleteNote.isPending;

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setShowBans(false);
      setEditing(false);
      setNoteError(null);
    }
  }

  function startEditing() {
    setNoteError(null);
    setEditing(true);
  }

  function save(text: string) {
    saveNote.mutate(
      { ...target, text },
      {
        onSuccess: () => {
          toast.success("Note saved");
          setEditing(false);
          setNoteError(null);
        },
        onError: (error) => setNoteError(noteErrorText(error)),
      }
    );
  }

  function remove() {
    deleteNote.mutate(target, {
      onSuccess: () => {
        toast.success("Note deleted");
        setEditing(false);
        setNoteError(null);
      },
      onError: (error) => setNoteError(noteErrorText(error)),
    });
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="size-6 rounded-md border-border bg-popover/85 font-mono text-xs text-foreground shadow-sm backdrop-blur-md hover:bg-accent hover:text-accent-foreground"
            aria-label={`View stats for ${player.name}`}
            title={`View stats for ${player.name}`}
          />
        }
      >
        ?
      </PopoverTrigger>
      <PopoverContent
        anchor={anchorRef}
        side="bottom"
        align="end"
        sideOffset={6}
        className="w-[clamp(20rem,var(--anchor-width),30rem)] max-h-[min(36rem,var(--available-height))] max-w-[calc(100vw_-_2rem)] gap-3 overflow-y-auto p-3"
      >
        <div className="flex items-start justify-between gap-2">
          <PopoverHeader className="min-w-0">
            <PopoverTitle className="truncate">{player.name}</PopoverTitle>
            <PopoverDescription>Player stats</PopoverDescription>
          </PopoverHeader>
          {canEditNote && !editing ? (
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="shrink-0"
              aria-label={ownNote ? "Edit note" : "Add a note"}
              title={ownNote ? "Edit your note about this player" : "Add a note about this player"}
              onClick={startEditing}
            >
              <Pencil />
            </Button>
          ) : null}
        </div>

        {stats.isLoading ? (
          <div className="space-y-2" aria-label="Loading player stats">
            <Skeleton className="h-12" />
            <Skeleton className="h-20" />
          </div>
        ) : stats.isError || !stats.data ? (
          <p className="rounded-lg border border-destructive/30 p-2 text-xs text-destructive">
            Player stats are currently unavailable.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 overflow-hidden rounded-lg border border-border sm:grid-cols-3">
              <div className="border-b border-border p-2 sm:border-b-0 sm:border-r">
                <p className={SECTION_LABEL}>Global Wails bans</p>
                <p className="mt-1 inline-flex min-w-8 items-center justify-center rounded-md border border-border px-2 py-1 text-lg font-semibold tabular-nums">
                  {stats.data.globalBanCount}
                </p>
              </div>
              <div className="border-b border-border p-2 sm:border-b-0 sm:border-r">
                <p className={SECTION_LABEL}>Playtime here</p>
                <p className="mt-1 inline-flex items-center rounded-md border border-border px-2 py-1 text-lg font-semibold tabular-nums">
                  {formatPlaytime(Math.floor(stats.data.playTimeSeconds / 60))}
                </p>
              </div>
              <div className="p-2">
                <p className={SECTION_LABEL}>Player status</p>
                <p
                  className={
                    isPotentialThreat
                      ? "mt-1 inline-flex items-center rounded-md border border-destructive/50 bg-destructive/10 px-2 py-1 text-xs font-semibold text-destructive"
                      : "mt-1 inline-flex items-center rounded-md border border-emerald-500/50 bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-400"
                  }
                >
                  {isPotentialThreat ? "Potential Threat" : "Safe Player"}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className={SECTION_LABEL}>Notes</p>
              {editing ? (
                <PlayerNoteEditor
                  initialText={ownNote?.text ?? ""}
                  hasNote={Boolean(ownNote)}
                  pending={notePending}
                  serverError={noteError}
                  onSave={save}
                  onDelete={remove}
                  onCancel={() => {
                    setEditing(false);
                    setNoteError(null);
                  }}
                />
              ) : null}
              <PlayerNoteList notes={listedNotes} />
              {!editing && notes.length === 0 ? (
                <p className="rounded-lg border border-border p-2 text-xs text-muted-foreground">
                  No notes about this player yet.
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className={SECTION_LABEL}>Ban reasons</p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  aria-expanded={showBans}
                  onClick={() => setShowBans((shown) => !shown)}
                >
                  {showBans ? "Hide bans" : "Show bans"}
                </Button>
              </div>
              {showBans ? (
                stats.data.recentBans.length === 0 ? (
                  <p className="rounded-lg border border-border p-2 text-xs text-muted-foreground">No Wails bans found.</p>
                ) : (
                  <>
                    <div className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                      {stats.data.recentBans.map((ban, index) => (
                        <div key={`${ban.bannedAt}:${index}`} className="flex items-start justify-between gap-2 p-2 text-xs">
                          <span className="min-w-0 break-words">{ban.reason}</span>
                          <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                            <span className="inline-flex items-center gap-1 text-muted-foreground">
                              {ban.country ? (
                                <>
                                  <Flag code={ban.country} className="h-3 w-[18px] bg-muted ring-border" />
                                  {countryName(ban.country)}
                                </>
                              ) : (
                                "Unknown location"
                              )}
                            </span>
                            <span
                              className={
                                ban.active
                                  ? "whitespace-nowrap text-destructive"
                                  : "whitespace-nowrap text-muted-foreground"
                              }
                            >
                              {ban.active ? "Active" : "Past"} · {banDateFormatter.format(new Date(ban.bannedAt))}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                    {stats.data.globalBanCount > stats.data.recentBans.length ? (
                      <p className="text-[11px] text-muted-foreground">
                        Showing the latest {LIVE_PLAYER_BAN_LIST_LIMIT} of {stats.data.globalBanCount} bans.
                      </p>
                    ) : null}
                  </>
                )
              ) : null}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
