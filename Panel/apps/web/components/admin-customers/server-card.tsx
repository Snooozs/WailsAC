"use client";

import { Ban, Copy, ExternalLink, Minus, Plus, RotateCcw, Server, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { OnlineBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { AdminCustomerServer } from "@/lib/types";
import { cn } from "@/lib/utils";

import type { CustomerDialog } from "./actions";
import { daysUntil, fmtDate, useNow } from "./format";

export function ServerCard({
  server: s,
  onCopy,
  onToggle,
  onDialog,
}: {
  server: AdminCustomerServer;
  onCopy: (value: string) => void;
  onToggle: () => void;
  onDialog: (dialog: CustomerDialog) => void;
}) {
  // The bar fills from empty on mount so the remaining time slides in instead of snapping.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const now = useNow();
  const online = s.serverInfo?.isOnline ?? false;
  const expired = s.expiresAt !== null && Date.parse(s.expiresAt) < now;
  const daysLeft = s.expiresAt ? daysUntil(s.expiresAt, now) : null;
  const span = s.expiresAt ? Date.parse(s.expiresAt) - Date.parse(s.createdAt) : 0;
  const remaining = s.expiresAt && span > 0 ? Math.min(100, Math.max(0, ((Date.parse(s.expiresAt) - now) / span) * 100)) : 100;
  const hasHistory = s.playerCount > 0 || s.banCount > 0;

  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Server className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="font-medium">{s.serverName}</p>
            <p className="font-mono text-xs text-muted-foreground">{s.licenseKey}</p>
          </div>
          <div className="ml-2 flex flex-wrap items-center gap-1.5">
            <OnlineBadge isOnline={online} />
            {s.isBanned ? (
              <Badge variant="outline" className="border-primary/50 text-primary">
                Suspended
              </Badge>
            ) : expired ? (
              <Badge variant="outline" className="text-muted-foreground">
                Expired
              </Badge>
            ) : (
              <Badge variant="outline" className="border-emerald-500/40 text-emerald-500">
                Active
              </Badge>
            )}
            <Badge variant="secondary">{s.licenseType}</Badge>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            nativeButton={false}
            render={<Link href={`/dashboard/admin/servers/${s.id}`} />}
          >
            <ExternalLink /> Admin page
          </Button>
        </div>

        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Server IP</dt>
            <dd className="font-mono">{s.serverIp ?? <span className="font-sans text-muted-foreground">Not bound</span>}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">License key</dt>
            <dd className="flex items-center gap-1 font-mono">
              <span className="truncate">{s.licenseKey}</span>
              <Button size="icon-xs" variant="ghost" onClick={() => onCopy(s.licenseKey)} aria-label="Copy license key">
                <Copy />
              </Button>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Version · players</dt>
            <dd>
              {s.serverInfo?.version ?? "–"}
              {online && s.serverInfo && (
                <span className="text-muted-foreground">
                  {" "}
                  · {s.serverInfo.playerCount}/{s.serverInfo.maxSlots}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Players seen · bans issued</dt>
            <dd className="tabular-nums">
              {s.playerCount} · {s.banCount}
            </dd>
          </div>
        </dl>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">Expires</span>
            <span>
              {fmtDate(s.expiresAt)}
              {daysLeft !== null && (
                <span className={cn("ml-1.5", daysLeft <= 7 ? "text-amber-500" : "text-muted-foreground")}>
                  {daysLeft >= 0 ? `${daysLeft} days left` : `${-daysLeft} days ago`}
                </span>
              )}
            </span>
          </div>
          <Progress value={shown ? remaining : 0} className="gap-0" />
        </div>

        {s.isBanned && (
          <div className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm text-primary">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <span>
              <b>Server suspended:</b> {s.banReason || "No reason given"}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <Button size="sm" variant={s.isBanned ? "outline" : "destructive"} onClick={onToggle}>
            <Ban /> {s.isBanned ? "Unsuspend server" : "Suspend server"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={s.expiresAt === null}
            title={s.expiresAt === null ? "Lifetime license" : undefined}
            onClick={() => onDialog({ type: "add-time", serverId: s.id })}
          >
            <Plus /> Add time
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={s.expiresAt === null}
            title={s.expiresAt === null ? "Lifetime license" : undefined}
            onClick={() => onDialog({ type: "remove-time", serverId: s.id })}
          >
            <Minus /> Remove time
          </Button>
          <Button size="sm" variant="outline" disabled={s.serverIp === null} onClick={() => onDialog({ type: "reset-ip", serverId: s.id })}>
            <RotateCcw /> Reset IP
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
            title={hasHistory ? "Has players or bans on record" : undefined}
            onClick={() => onDialog({ type: "delete-server", serverId: s.id })}
          >
            <Trash2 /> Delete
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
