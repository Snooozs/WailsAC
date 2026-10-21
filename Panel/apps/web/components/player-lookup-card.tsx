"use client";

import {
  CalendarPlus,
  Check,
  Clock,
  Copy,
  Fingerprint,
  Gamepad2,
  Globe,
  Hash,
  History,
  IdCard,
  MessageCircle,
  Server,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PlayerAvatar } from "@/components/player-avatar";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatPlaytime, formatRelative } from "@/lib/format";
import type { Identifier, Player } from "@/lib/types";
import { cn } from "@/lib/utils";

const IDENTIFIER_META: Record<string, { label: string; icon: LucideIcon }> = {
  STEAM: { label: "Steam", icon: Gamepad2 },
  DISCORD: { label: "Discord", icon: MessageCircle },
  LICENSE: { label: "License", icon: IdCard },
  LICENSE2: { label: "License 2", icon: IdCard },
  FIVEM: { label: "FiveM", icon: Server },
  HWID: { label: "HWID", icon: Fingerprint },
  IP: { label: "IP", icon: Globe },
  XBL: { label: "Xbox", icon: Gamepad2 },
  LIVE: { label: "Live", icon: Gamepad2 },
};

function identifierMeta(type: string) {
  const key = String(type).toUpperCase();
  return IDENTIFIER_META[key] ?? { label: key === "OTHER" ? "Other" : key, icon: Hash };
}

function StatTile({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-background/40 px-3.5 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="truncate text-sm font-semibold tabular-nums">{value}</p>
        {hint && <p className="truncate text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

function IdentifierChip({ identifier }: { identifier: Identifier }) {
  const [copied, setCopied] = useState(false);
  const { label, icon: Icon } = identifierMeta(identifier.type);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(identifier.value);
      setCopied(true);
      toast.success(`${label} identifier copied`);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={`Copy ${identifier.value}`}
      className="group flex min-w-0 items-center gap-3 rounded-xl border bg-background/40 px-3 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-primary/15 group-hover:text-primary">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {label}
          {identifier.isCurrent && (
            <span className="inline-flex items-center gap-1 normal-case tracking-normal text-emerald-400">
              <span className="size-1.5 rounded-full bg-emerald-400" /> current
            </span>
          )}
          {identifier.seenCount !== undefined && identifier.seenCount > 0 && (
            <span className="normal-case tracking-normal">seen {identifier.seenCount}×</span>
          )}
        </span>
        <span className="block truncate font-mono text-xs text-foreground/90">{identifier.value}</span>
      </span>
      {copied ? (
        <Check className="size-4 shrink-0 text-emerald-400" />
      ) : (
        <Copy className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      )}
    </button>
  );
}

export function PlayerLookupCard({ player }: { player: Player }) {
  const banned = player.isBanned;

  return (
    <article
      className={cn(
        "@container relative overflow-hidden rounded-2xl border bg-card/80 p-5 shadow-lg shadow-black/20 backdrop-blur-sm",
        banned && "border-primary/40"
      )}
    >
      {banned && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_120%_at_0%_0%,oklch(0.604_0.213_29/0.14),transparent_70%)]"
        />
      )}

      <header className="relative flex flex-wrap items-center gap-3">
        <PlayerAvatar name={player.playerName} banned={banned} className="size-12 text-sm" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold leading-tight">{player.playerName}</h2>
          <p className="truncate font-mono text-xs text-muted-foreground">{player.playerLicense}</p>
        </div>
        {banned ? (
          <Badge className="gap-1.5 border-primary/50 bg-primary/15 text-primary" variant="outline">
            <ShieldAlert className="size-3.5" /> Banned
          </Badge>
        ) : (
          <Badge variant="outline" className="gap-1.5 border-emerald-500/40 text-emerald-400">
            <span className="size-1.5 rounded-full bg-emerald-400" /> No active ban
          </Badge>
        )}
      </header>

      <div className="relative mt-5 grid gap-3 @2xl:grid-cols-3">
        <StatTile icon={Clock} label="Playtime" value={formatPlaytime(player.playTimeMinutes)} />
        <StatTile
          icon={CalendarPlus}
          label="First joined"
          value={formatRelative(player.firstJoin)}
          hint={formatDate(player.firstJoin)}
        />
        <StatTile
          icon={History}
          label="Last seen"
          value={formatRelative(player.lastJoin)}
          hint={formatDate(player.lastJoin)}
        />
      </div>

      <section className="relative mt-5">
        <h3 className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Identifiers
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium normal-case tracking-normal">
            {player.identifiers.length}
          </span>
        </h3>
        {player.identifiers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No identifiers recorded for this player.</p>
        ) : (
          <div className="grid gap-2.5 @3xl:grid-cols-2">
            {player.identifiers.map((identifier) => (
              <IdentifierChip key={`${identifier.type}-${identifier.value}`} identifier={identifier} />
            ))}
          </div>
        )}
      </section>
    </article>
  );
}

export function PlayerLookupSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      {[0, 1].map((key) => (
        <div key={key} className="animate-pulse rounded-2xl border bg-card/60 p-5">
          <div className="flex items-center gap-3">
            <div className="size-12 rounded-full bg-muted" />
            <div className="space-y-2">
              <div className="h-4 w-40 rounded bg-muted" />
              <div className="h-3 w-64 rounded bg-muted/70" />
            </div>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((tile) => (
              <div key={tile} className="h-[68px] rounded-xl bg-muted/50" />
            ))}
          </div>
          <div className="mt-5 grid gap-2.5 md:grid-cols-2">
            {[0, 1, 2, 3].map((chip) => (
              <div key={chip} className="h-[58px] rounded-xl bg-muted/40" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
