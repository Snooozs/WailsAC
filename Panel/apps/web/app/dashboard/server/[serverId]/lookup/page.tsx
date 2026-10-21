"use client";

import { SearchX, UserSearch } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { PlayerLookupCard, PlayerLookupSkeleton } from "@/components/player-lookup-card";
import { PlayerSearchCombobox, type PlayerLookupTarget } from "@/components/player-search-combobox";
import { Button } from "@/components/ui/button";
import { usePlayers } from "@/lib/queries";

export default function LookupPage() {
  const params = useParams<{ serverId: string }>();
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<PlayerLookupTarget | null>(null);
  const { data: players, isLoading } = usePlayers(params.serverId, target?.term ?? "");

  const submit = () => {
    const term = query.trim();
    setTarget(term ? { term, label: term } : null);
  };

  const results = target ? players : undefined;

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Identifier Lookup" description="Search by any FiveM identifier or name" />

      <form
        className="flex max-w-3xl items-start gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <PlayerSearchCombobox
          licenseId={params.serverId}
          value={query}
          onValueChange={setQuery}
          onSelect={(player) => {
            setQuery(player.playerName);
            setTarget({ term: player.playerLicense, label: player.playerName });
          }}
          onSubmit={submit}
        />
        <Button type="submit" className="h-11 rounded-xl px-5" disabled={!query.trim()}>
          Look up
        </Button>
      </form>

      {!target && (
        <div className="flex max-w-3xl flex-col items-center gap-3 rounded-2xl border border-dashed bg-card/40 px-6 py-14 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-primary/12 text-primary">
            <UserSearch className="size-6" />
          </span>
          <p className="font-medium">Find a player</p>
          <p className="max-w-md text-sm text-muted-foreground">
            Type at least two letters of a name and pick a suggestion, or paste a full identifier such as a license,
            Steam, Discord or HWID value.
          </p>
        </div>
      )}

      {target && isLoading && <PlayerLookupSkeleton />}

      {target && !isLoading && results && (
        <div className="max-w-5xl space-y-4">
          {results.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {results.length === 1 ? "1 player" : `${results.length} players`} found for{" "}
              <span className="font-medium text-foreground">&quot;{target.label}&quot;</span>
            </p>
          )}
          {results.length === 0 && (
            <div className="flex max-w-3xl flex-col items-center gap-2 rounded-2xl border border-dashed bg-card/40 px-6 py-12 text-center">
              <SearchX className="size-8 text-muted-foreground" />
              <p className="font-medium">No matches for &quot;{target.label}&quot;</p>
              <p className="text-sm text-muted-foreground">Check the spelling or try another identifier of the player.</p>
            </div>
          )}
          {results.map((player) => (
            <PlayerLookupCard key={player.id} player={player} />
          ))}
        </div>
      )}
    </div>
  );
}
