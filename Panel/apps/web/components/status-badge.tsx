import { Badge } from "@/components/ui/badge";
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
  ON_FOOT: "Zu Fuß",
  IN_VEHICLE: "Im Fahrzeug",
  SWIMMING: "Schwimmt",
  DEAD: "Tot",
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

export function TicketStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    OPEN: "border-emerald-500/40 text-emerald-500",
    IN_PROGRESS: "border-amber-500/40 text-amber-500",
    CLOSED: "border-muted-foreground/30 text-muted-foreground",
  };
  const labels: Record<string, string> = {
    OPEN: "Offen",
    IN_PROGRESS: "In Bearbeitung",
    CLOSED: "Geschlossen",
  };
  return (
    <Badge variant="outline" className={cn("rounded-none", styles[status])}>
      {labels[status] ?? status}
    </Badge>
  );
}
