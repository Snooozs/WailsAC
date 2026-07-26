import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function OnlineBadge({ isOnline }: { isOnline: boolean }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5 rounded-none",
        isOnline ? "border-emerald-500/40 text-emerald-500" : "border-muted-foreground/30 text-muted-foreground"
      )}
    >
      <span className={cn("size-1.5 rounded-full", isOnline ? "bg-emerald-500" : "bg-muted-foreground/50")} />
      {isOnline ? "Online" : "Offline"}
    </Badge>
  );
}

const LIVE_STATUS_STYLES: Record<string, string> = {
  ON_FOOT: "border-muted-foreground/30 text-muted-foreground",
  IN_VEHICLE: "border-sky-500/40 text-sky-500",
  SWIMMING: "border-sky-500/40 text-sky-500",
  DEAD: "border-red-600/60 text-red-500",
};

const LIVE_STATUS_LABELS: Record<string, string> = {
  ON_FOOT: "On foot",
  IN_VEHICLE: "In vehicle",
  SWIMMING: "Swimming",
  DEAD: "Dead",
};

export function LivePlayerStatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="outline" className={cn("rounded-none", LIVE_STATUS_STYLES[status])}>
      {LIVE_STATUS_LABELS[status] ?? status}
    </Badge>
  );
}

const SEVERITY_STYLES: Record<string, string> = {
  info: "border-sky-500/40 text-sky-500",
  ok: "border-emerald-500/40 text-emerald-500",
  warn: "border-amber-500/40 text-amber-500",
  dev: "border-muted-foreground/30 text-muted-foreground",
  warning: "border-amber-500/40 text-amber-500",
  detection: "border-primary/50 text-primary",
  critical: "border-red-600/60 text-red-500",
};

export function SeverityBadge({ severity }: { severity: string }) {
  return (
    <Badge variant="outline" className={cn("rounded-none capitalize", SEVERITY_STYLES[severity])}>
      {severity}
    </Badge>
  );
}

const TIER_STYLES: Record<string, string> = {
  TRIAL: "border-muted-foreground/30 text-muted-foreground",
  FREE: "border-muted-foreground/30 text-muted-foreground",
  BASIC: "border-sky-500/40 text-sky-500",
  PRO: "border-primary/50 text-primary",
  BUSINESS: "border-violet-500/40 text-violet-500",
  ENTERPRISE: "border-amber-500/40 text-amber-500",
  LIFETIME: "border-emerald-500/40 text-emerald-500",
};

export function TierBadge({ tier }: { tier: string }) {
  return (
    <Badge variant="outline" className={cn("rounded-none", TIER_STYLES[tier])}>
      {tier}
    </Badge>
  );
}

/** Reported anticheat version vs. the latest uploaded Version (see admin/server-health,
 *  licenses/:id/health). "Current" (green) if it matches, "Outdated" (amber) otherwise. */
export function VersionStatusBadge({ onLatest }: { onLatest: boolean }) {
  return (
    <Badge
      variant="outline"
      className={cn("rounded-none", onLatest ? "border-emerald-500/40 text-emerald-500" : "border-amber-500/40 text-amber-500")}
    >
      {onLatest ? "Current" : "Outdated"}
    </Badge>
  );
}

const HEALTH_STATUS_STYLES: Record<string, string> = {
  healthy: "border-emerald-500/40 text-emerald-500",
  partial: "border-amber-500/40 text-amber-500",
  unhealthy: "border-red-600/60 text-red-500",
};

const HEALTH_STATUS_LABELS: Record<string, string> = {
  healthy: "Fully Healthy",
  partial: "Partial Health",
  unhealthy: "Unhealthy",
};

/** Combined health status (2026-07-24) — computed server-side from the self-check map
 *  (ServerInfo.health, an open string->boolean map the FiveM client extends over time) PLUS
 *  recent devlog severity counts (see apps/server/src/lib/health-status.ts). Replaced the old
 *  raw "N/M checks passed" count with this friendlier status on user request. The hover tooltip
 *  still lists any individually failing check names — never devlog message content, which stays
 *  admin-only (see the separate staff-only devlogs view). */
export function ChecksSummaryBadge({
  status,
  checks,
}: {
  status: "healthy" | "partial" | "unhealthy";
  checks: Record<string, boolean>;
}) {
  const failing = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);

  const badge = (
    <Badge variant="outline" className={cn("rounded-none", HEALTH_STATUS_STYLES[status])}>
      {HEALTH_STATUS_LABELS[status] ?? status}
    </Badge>
  );

  if (failing.length === 0) return badge;

  return (
    <Tooltip>
      <TooltipTrigger render={<span className="cursor-default" />}>{badge}</TooltipTrigger>
      <TooltipContent>{failing.join(", ")}</TooltipContent>
    </Tooltip>
  );
}

export function TicketStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    OPEN: "border-emerald-500/40 text-emerald-500",
    IN_PROGRESS: "border-amber-500/40 text-amber-500",
    CLOSED: "border-muted-foreground/30 text-muted-foreground",
  };
  const labels: Record<string, string> = {
    OPEN: "Open",
    IN_PROGRESS: "In progress",
    CLOSED: "Closed",
  };
  return (
    <Badge variant="outline" className={cn("rounded-none", styles[status])}>
      {labels[status] ?? status}
    </Badge>
  );
}
