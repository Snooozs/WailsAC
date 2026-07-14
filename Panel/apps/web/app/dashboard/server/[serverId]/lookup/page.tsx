"use client";

import { Search } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatDate, formatPlaytime } from "@/lib/format";
import { usePlayers } from "@/lib/queries";

export default function LookupPage() {
  const params = useParams<{ serverId: string }>();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const { data: players } = usePlayers(params.serverId, submitted);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Identifier-Lookup" description="Suche nach Steam, Discord, HWID, IP oder Name" />

      <form
        className="flex max-w-xl gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(query);
        }}
      >
        <Input
          placeholder="z.B. steam:110000... oder Spielername"
          className="rounded-none"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button type="submit" className="rounded-none">
          <Search className="size-4" /> Suchen
        </Button>
      </form>

      {submitted && (
        <div className="space-y-3">
          {players?.length === 0 && (
            <p className="text-sm text-muted-foreground">Keine Treffer für &quot;{submitted}&quot;.</p>
          )}
          {players?.map((player) => (
            <Card key={player.id}>
              <CardContent className="space-y-3 py-4">
                <div className="flex items-center justify-between">
                  <p className="font-semibold">{player.playerName}</p>
                  {player.isBanned && (
                    <Badge variant="outline" className="rounded-none border-primary/50 text-primary">
                      Gebannt
                    </Badge>
                  )}
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {player.identifiers.map((id) => (
                    <div key={id.value} className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                      <Badge variant="outline" className="rounded-none">
                        {id.type}
                      </Badge>
                      {id.value}
                    </div>
                  ))}
                </div>
                <div className="flex gap-6 text-xs text-muted-foreground">
                  <span>Spielzeit: {formatPlaytime(player.playTimeMinutes)}</span>
                  <span>Erster Join: {formatDate(player.firstJoin)}</span>
                  <span>Letzter Join: {formatDate(player.lastJoin)}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
