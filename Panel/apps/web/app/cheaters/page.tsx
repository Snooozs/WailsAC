"use client";

import { ShieldAlert } from "lucide-react";

import { PublicNav } from "@/components/public-nav";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, maskIdentifier } from "@/lib/format";
import { usePublicBans } from "@/lib/queries";

export default function CheatersPage() {
  const { data: bans, isLoading } = usePublicBans();

  return (
    <div className="flex min-h-screen flex-col">
      <PublicNav />
      <div className="mx-auto max-w-4xl px-4 py-12 md:px-6">
        <div className="flex items-center gap-3">
          <ShieldAlert className="size-8 text-primary" />
          <div>
            <h1 className="text-2xl font-bold">Hall of Shame</h1>
            <p className="text-sm text-muted-foreground">Öffentlich einsehbare Bans über alle Wails-geschützten Server</p>
          </div>
        </div>

        <div className="mt-8 space-y-2">
          {isLoading
            ? Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)
            : bans?.map((ban) => {
                const steam = ban.identifiers.find((i) => i.type === "STEAM");
                return (
                  <Card key={ban.id}>
                    <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div>
                        <p className="font-medium">{ban.playerName}</p>
                        <p className="font-mono text-xs text-muted-foreground">{steam ? maskIdentifier(steam.value) : ""}</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <Badge variant="outline" className="rounded-none">
                          {ban.detectionType}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{formatDate(ban.bannedAt)}</span>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
        </div>
      </div>
    </div>
  );
}
