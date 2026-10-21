"use client";

import { Loader2, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { PlayerAvatar } from "@/components/player-avatar";
import { Badge } from "@/components/ui/badge";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { formatRelative } from "@/lib/format";
import { PLAYER_SUGGESTION_MIN_CHARS, usePlayerSuggestions } from "@/lib/queries";
import type { Player } from "@/lib/types";
import { cn } from "@/lib/utils";

export type PlayerLookupTarget = { term: string; label: string };

function Highlight({ text, term }: { text: string; term: string }) {
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-primary/25 px-0.5 text-foreground">{text.slice(index, index + term.length)}</mark>
      {text.slice(index + term.length)}
    </>
  );
}

function matches(player: Player, term: string): { byName: boolean; identifier?: string } {
  const needle = term.toLowerCase();
  if (player.playerName.toLowerCase().includes(needle)) return { byName: true };
  const identifier = player.identifiers.find((entry) => entry.value.toLowerCase().includes(needle));
  return { byName: false, identifier: identifier?.value };
}

export function PlayerSearchCombobox({
  licenseId,
  value,
  onValueChange,
  onSelect,
  onSubmit,
}: {
  licenseId: string;
  value: string;
  onValueChange: (value: string) => void;
  onSelect: (player: Player) => void;
  onSubmit: () => void;
}) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const term = value.trim();
  const debounced = useDebouncedValue(term, 180);
  const { data, isFetching } = usePlayerSuggestions(licenseId, debounced);

  const suggestions = useMemo(() => {
    if (term.length < PLAYER_SUGGESTION_MIN_CHARS) return [];
    return (data ?? [])
      .map((player) => ({ player, hit: matches(player, term) }))
      .filter(({ hit }) => hit.byName || hit.identifier)
      .sort((a, b) => Number(b.hit.byName) - Number(a.hit.byName));
  }, [data, term]);

  const showList = open && term.length >= PLAYER_SUGGESTION_MIN_CHARS;
  const searching = isFetching && suggestions.length === 0;

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const choose = (player: Player) => {
    setOpen(false);
    setActive(-1);
    onSelect(player);
  };

  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        type="text"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Player name, or an identifier like license2:… / steam:… / discord:…"
        value={value}
        onChange={(event) => {
          onValueChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && suggestions.length > 0) {
            event.preventDefault();
            setOpen(true);
            setActive((current) => (current + 1) % suggestions.length);
          } else if (event.key === "ArrowUp" && suggestions.length > 0) {
            event.preventDefault();
            setOpen(true);
            setActive((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (showList && active >= 0 && suggestions[active]) choose(suggestions[active].player);
            else {
              setOpen(false);
              onSubmit();
            }
          } else if (event.key === "Escape") {
            setOpen(false);
            setActive(-1);
          }
        }}
        className="h-11 w-full rounded-xl border border-input bg-background/60 pl-10 pr-10 text-sm outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
      />
      {isFetching && term.length >= PLAYER_SUGGESTION_MIN_CHARS && (
        <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
      )}

      {showList && (
        <div className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-xl border bg-popover/95 shadow-2xl shadow-black/50 backdrop-blur">
          <ul id={listId} role="listbox" aria-label="Matching players" className="max-h-80 overflow-y-auto p-1.5">
            {suggestions.map(({ player, hit }, index) => (
              <li
                key={player.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(player)}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 transition-colors",
                  index === active ? "bg-primary/15" : "hover:bg-muted/60"
                )}
              >
                <PlayerAvatar name={player.playerName} banned={player.isBanned} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    <Highlight text={player.playerName} term={hit.byName ? term : ""} />
                  </p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {hit.byName ? (
                      <span className="font-sans">Last seen {formatRelative(player.lastJoin)}</span>
                    ) : (
                      <Highlight text={hit.identifier ?? ""} term={term} />
                    )}
                  </p>
                </div>
                {player.isBanned && (
                  <Badge variant="outline" className="shrink-0 border-primary/50 text-primary">
                    Banned
                  </Badge>
                )}
              </li>
            ))}
            {searching && (
              <li role="presentation" className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Searching players…
              </li>
            )}
            {!searching && suggestions.length === 0 && (
              <li role="presentation" className="px-3 py-3 text-sm text-muted-foreground">
                No known player matches “{term}”. Press Enter to search every identifier anyway.
              </li>
            )}
          </ul>
          <div className="flex items-center justify-between gap-3 border-t bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>↑ ↓ to move · Enter to pick · Esc to close</span>
            {suggestions.length > 0 && <span>{suggestions.length} suggested</span>}
          </div>
        </div>
      )}
    </div>
  );
}
