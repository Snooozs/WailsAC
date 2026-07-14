"use client";

import { Search } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { LivePlayerStatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate, formatPlaytime, formatRelative, maskIdentifier } from "@/lib/format";
import { usePlayers, useLivePlayers } from "@/lib/queries";

export default function PlayersPage() {
  const params = useParams<{ serverId: string }>();
  const [search, setSearch] = useState("");
  const { data: players, isLoading } = usePlayers(params.serverId, search);
  const { data: livePlayers, isLoading: isLoadingLive } = useLivePlayers(params.serverId);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Spieler" description={`${players?.length ?? 0} bekannte Spieler`} />

      <Tabs defaultValue="live">
        <TabsList className="rounded-none">
          <TabsTrigger value="live" className="rounded-none">
            Live {livePlayers && livePlayers.length > 0 ? `(${livePlayers.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="history" className="rounded-none">
            Verlauf
          </TabsTrigger>
        </TabsList>

        <TabsContent value="live" className="space-y-4 pt-4">
          {isLoadingLive ? (
            <Skeleton className="h-96 w-full" />
          ) : (
            <div className="border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Health</TableHead>
                    <TableHead>Ping</TableHead>
                    <TableHead>Position</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {livePlayers?.map((player) => (
                    <TableRow key={player.id}>
                      <TableCell className="font-medium">{player.name}</TableCell>
                      <TableCell>
                        <LivePlayerStatusBadge status={player.status} />
                      </TableCell>
                      <TableCell className="w-32">
                        <div className="flex items-center gap-2">
                          <Progress value={player.health} className="w-20" />
                          <span className="text-xs text-muted-foreground tabular-nums">{player.health}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground tabular-nums">{player.ping} ms</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {player.position.x.toFixed(0)}, {player.position.y.toFixed(0)}, {player.position.z.toFixed(0)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {livePlayers?.length === 0 && (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  Gerade niemand online, oder der Anticheat ist nicht verbunden.
                </p>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="history" className="space-y-4 pt-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              placeholder="Name, Steam/Discord/HWID/IP…"
              className="rounded-none pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {isLoading ? (
            <Skeleton className="h-96 w-full" />
          ) : (
            <div className="border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Steam</TableHead>
                    <TableHead>Spielzeit</TableHead>
                    <TableHead>Erster Join</TableHead>
                    <TableHead>Letzter Join</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {players?.map((player) => {
                    const steam = player.identifiers.find((i) => i.type === "STEAM");
                    return (
                      <TableRow key={player.id}>
                        <TableCell className="font-medium">{player.playerName}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {steam ? maskIdentifier(steam.value) : "–"}
                        </TableCell>
                        <TableCell>{formatPlaytime(player.playTimeMinutes)}</TableCell>
                        <TableCell className="text-muted-foreground">{formatDate(player.firstJoin)}</TableCell>
                        <TableCell className="text-muted-foreground">{formatRelative(player.lastJoin)}</TableCell>
                        <TableCell>
                          {player.isBanned ? (
                            <Badge variant="outline" className="rounded-none border-primary/50 text-primary">
                              Gebannt
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
                              Aktiv
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {players?.length === 0 && (
                <p className="p-8 text-center text-sm text-muted-foreground">Keine Spieler gefunden.</p>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
