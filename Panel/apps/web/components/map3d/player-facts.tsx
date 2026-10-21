"use client";

import { Car, Crosshair, Heart, MapPin, Shield, Wifi, type LucideIcon } from "lucide-react";

import { formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import type { LivePlayerState } from "@/lib/types";

export const STATUS_LABEL: Record<LivePlayerState["status"], string> = {
  ON_FOOT: "On foot",
  IN_VEHICLE: "In vehicle",
  SWIMMING: "Swimming",
  DEAD: "Dead",
};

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

/** Health, armor, ping, vehicle or speed, weapon and heading of one live player, as small tiles. */
export function PlayerFacts({ player }: { player: LivePlayerState }) {
  const weapon = player.weapon ? formatGtaModelName(getGtaModel(player.weapon, "weapons")) ?? "Unknown weapon" : null;
  const vehicleModel = player.vehicle ? formatGtaModelName(getGtaModel(player.vehicle.model, "vehicles")) ?? "Unknown vehicle" : null;
  const speed = player.vehicle?.speed ?? player.speed;
  const kmh = speed === undefined ? null : `${(speed * 3.6).toFixed(0)} km/h`;
  const vehicleHint = player.vehicle
    ? [kmh, player.vehicle.health === undefined ? null : `${player.vehicle.health} HP`].filter(Boolean).join(" · ")
    : undefined;

  return (
    <div className="grid grid-cols-2 gap-2">
      <Meter icon={Heart} label="Health" value={player.health} tone="#ff5b4f" />
      <Meter icon={Shield} label="Armor" value={player.armor} tone="#38bdf8" />
      <Fact icon={Wifi} label="Ping" value={`${player.ping} ms`} hint={player.fps === undefined ? undefined : `${Math.round(player.fps)} FPS`} />
      <Fact icon={Car} label={player.vehicle ? "Vehicle" : "Speed"} value={vehicleModel ?? kmh ?? "–"} hint={vehicleHint} />
      <Fact icon={Crosshair} label="Weapon" value={weapon ?? "–"} hint={weapon && player.ammo !== undefined ? `${player.ammo} rounds` : undefined} />
      <Fact icon={MapPin} label="Heading" value={`${Math.round(player.heading)}°`} />
    </div>
  );
}
