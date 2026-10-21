"use client";

import { ArrowLeft, Car, Check, Copy, Crosshair, Flame, Heart, Loader2, LocateFixed, MapPin, Shield, Video, VideoOff, Wifi, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { GLASS } from "@/components/map3d/map-panels";
import { StreamViewer } from "@/components/stream-viewer";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import { STATUS_COLOR } from "@/lib/map3d/player-layer";
import type { LivePlayerState } from "@/lib/types";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<LivePlayerState["status"], string> = {
  ON_FOOT: "On foot",
  IN_VEHICLE: "In vehicle",
  SWIMMING: "Swimming",
  DEAD: "Dead",
};

// A click on a dot opens a live capture on that player's own machine, so a quick run of clicks across
// several dots must not start one per dot: the stream starts once the selection has rested this long.
const STREAM_START_DELAY_MS = 700;

function Meter({ icon: Icon, label, value, tone }: { icon: LucideIcon; label: string; value: number; tone: string }) {
  const percent = Math.max(0, Math.min(100, value));
  return (
    <div className="rounded-xl bg-white/6 px-3 py-2">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wide text-white/50">
        <span className="flex items-center gap-1">
          <Icon className="size-3" /> {label}
        </span>
        <span className="font-mono text-xs normal-case tracking-normal text-white">{Math.round(value)}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${percent}%`, backgroundColor: tone }} />
      </div>
    </div>
  );
}

function Fact({ icon: Icon, label, value, hint }: { icon: LucideIcon; label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-white/6 px-3 py-2">
      <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-white/50">
        <Icon className="size-3" /> {label}
      </p>
      <p className="mt-0.5 truncate text-sm font-semibold">{value}</p>
      {hint && <p className="truncate text-[11px] text-white/50">{hint}</p>}
    </div>
  );
}

export function PlayerDock({
  licenseId,
  player,
  neighbours,
  hotspotRadius,
  following,
  onFollow,
  onBack,
  onSelectOther,
}: {
  licenseId: string;
  player: LivePlayerState;
  /** The other players in the same hotspot, empty when this one stands alone. */
  neighbours: LivePlayerState[];
  hotspotRadius: number;
  following: boolean;
  onFollow: (follow: boolean) => void;
  onBack: () => void;
  onSelectOther: (id: number) => void;
}) {
  const [streamOn, setStreamOn] = useState(true);
  const [copied, setCopied] = useState(false);
  const identity = `${player.id}:${player.connectionEpoch}:${player.resourceBootId}`;
  const settled = useDebouncedValue(identity, STREAM_START_DELAY_MS);
  const streaming = streamOn && settled === identity;

  const weapon = player.weapon ? formatGtaModelName(getGtaModel(player.weapon, "weapons")) ?? "Unknown weapon" : null;
  const vehicleModel = player.vehicle ? formatGtaModelName(getGtaModel(player.vehicle.model, "vehicles")) ?? "Unknown vehicle" : null;
  const speed = player.vehicle?.speed ?? player.speed;
  const coordinates = `${player.position.x.toFixed(1)}, ${player.position.y.toFixed(1)}, ${player.position.z.toFixed(1)}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(coordinates);
      setCopied(true);
      toast.success("Coordinates copied");
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  };

  return (
    <div className={cn(GLASS, "flex max-h-full w-[26rem] max-w-[calc(100vw-3rem)] flex-col overflow-hidden")}>
      <div className="flex items-center gap-2 border-b border-white/10 px-2.5 py-2">
        <button type="button" onClick={onBack} aria-label="Back to the player list" className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs text-white/70 hover:bg-white/10 hover:text-white">
          <ArrowLeft className="size-3.5" /> Players
        </button>
        <p className="min-w-0 flex-1 truncate text-center text-sm font-semibold">{player.name}</p>
        <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] uppercase tracking-wide" style={{ color: STATUS_COLOR[player.status] }}>
          {STATUS_LABEL[player.status]}
        </span>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <div className="space-y-2">
          {streaming ? (
            <StreamViewer
              key={identity}
              licenseId={licenseId}
              playerId={player.id}
              playerLicense={player.license}
              connectionEpoch={player.connectionEpoch}
              resourceBootId={player.resourceBootId}
              playerName={player.name}
              fps={player.fps}
              ping={player.ping}
            />
          ) : (
            <div className="flex aspect-video items-center justify-center rounded-xl border border-white/10 bg-black/40 text-sm text-white/60">
              {streamOn ? (
                <span className="flex items-center gap-2">
                  <Loader2 className="size-4 animate-spin" /> Starting the live view
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <VideoOff className="size-4" /> Live view is off
                </span>
              )}
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStreamOn((on) => !on)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/15 px-3 py-1.5 text-xs font-medium text-white/85 hover:bg-white/10"
            >
              {streamOn ? <VideoOff className="size-3.5" /> : <Video className="size-3.5" />} {streamOn ? "Stop live view" : "Start live view"}
            </button>
            <button
              type="button"
              onClick={() => onFollow(!following)}
              className={cn(
                "flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium",
                following ? "border-primary/60 bg-primary text-white hover:bg-primary/90" : "border-white/15 text-white/85 hover:bg-white/10"
              )}
            >
              <LocateFixed className="size-3.5" /> {following ? "Following" : "Follow"}
            </button>
          </div>
        </div>

        {neighbours.length > 0 && (
          <div className="rounded-xl border border-[#ff2d2d]/35 bg-[#ff2d2d]/10 p-2.5">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[#ff8a80]">
              <Flame className="size-3.5" /> Hotspot: {neighbours.length + 1} players within {hotspotRadius} m
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {neighbours.map((other) => (
                <button
                  key={other.id}
                  type="button"
                  onClick={() => onSelectOther(other.id)}
                  className="rounded-full bg-black/40 px-2.5 py-1 text-xs text-white/90 ring-1 ring-white/10 hover:bg-white/15"
                >
                  {other.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <Meter icon={Heart} label="Health" value={player.health} tone="#ff5b4f" />
          <Meter icon={Shield} label="Armor" value={player.armor} tone="#38bdf8" />
          <Fact icon={Wifi} label="Ping" value={`${player.ping} ms`} hint={player.fps === undefined ? undefined : `${Math.round(player.fps)} FPS`} />
          <Fact icon={Car} label={player.vehicle ? "Vehicle" : "Speed"} value={vehicleModel ?? (speed === undefined ? "–" : `${(speed * 3.6).toFixed(0)} km/h`)} hint={player.vehicle ? [speed === undefined ? null : `${(speed * 3.6).toFixed(0)} km/h`, player.vehicle.health === undefined ? null : `${player.vehicle.health} HP`].filter(Boolean).join(" · ") : undefined} />
          <Fact icon={Crosshair} label="Weapon" value={weapon ?? "–"} hint={weapon && player.ammo !== undefined ? `${player.ammo} rounds` : undefined} />
          <Fact icon={MapPin} label="Heading" value={`${Math.round(player.heading)}°`} />
        </div>

        <button
          type="button"
          onClick={copy}
          className="flex w-full items-center justify-between gap-2 rounded-xl bg-white/6 px-3 py-2 text-left font-mono text-xs text-white/80 hover:bg-white/10"
          title="Copy the coordinates"
        >
          <span className="truncate">{coordinates}</span>
          {copied ? <Check className="size-3.5 shrink-0 text-emerald-400" /> : <Copy className="size-3.5 shrink-0 text-white/50" />}
        </button>
      </div>
    </div>
  );
}
