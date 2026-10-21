"use client";

import {
  Car,
  Compass,
  Footprints,
  Heart,
  LocateFixed,
  Minus,
  Mountain,
  Plus,
  RotateCcw,
  Route,
  Search,
  Skull,
  Sun,
  Sunset,
  Moon,
  Tag,
  Users,
  Waves,
  Wifi,
  X,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import type { HeightSource } from "@/lib/map3d/heightfield";
import { LIGHTING_LABEL, type LightingPreset } from "@/lib/map3d/lighting";
import { STATUS_COLOR } from "@/lib/map3d/player-layer";
import { MAP_STYLE_LABEL, type MapStyle } from "@/lib/map3d/world";
import type { LivePlayerState } from "@/lib/types";
import { cn } from "@/lib/utils";

export const GLASS = "rounded-2xl border border-white/10 bg-black/55 text-white shadow-2xl shadow-black/40 backdrop-blur-md";

const STATUS_LABEL: Record<LivePlayerState["status"], string> = {
  ON_FOOT: "On foot",
  IN_VEHICLE: "In vehicle",
  SWIMMING: "Swimming",
  DEAD: "Dead",
};

const STATUS_ICON: Record<LivePlayerState["status"], LucideIcon> = {
  ON_FOOT: Footprints,
  IN_VEHICLE: Car,
  SWIMMING: Waves,
  DEAD: Skull,
};

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-white/5 p-1">
      {options.map((option) => {
        const Icon = option.icon;
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
              active ? "bg-primary/90 text-white shadow" : "text-white/70 hover:bg-white/10 hover:text-white"
            )}
          >
            {Icon && <Icon className="size-3.5" />}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function Toggle({ checked, onChange, icon: Icon, label }: { checked: boolean; onChange: (value: boolean) => void; icon: LucideIcon; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
        checked ? "border-primary/60 bg-primary/20 text-white" : "border-white/10 bg-white/5 text-white/65 hover:bg-white/10"
      )}
    >
      <Icon className="size-3.5" /> {label}
    </button>
  );
}

export type LayerState = {
  style: MapStyle;
  lighting: LightingPreset;
  relief: number;
  labels: boolean;
  trails: boolean;
};

export function LayerPanel({
  state,
  reliefSource,
  onChange,
}: {
  state: LayerState;
  reliefSource: HeightSource;
  onChange: (patch: Partial<LayerState>) => void;
}) {
  return (
    <div className={cn(GLASS, "w-64 space-y-3 p-3")}>
      <Segmented
        label="Map style"
        value={state.style}
        onChange={(style) => onChange({ style })}
        options={(Object.keys(MAP_STYLE_LABEL) as MapStyle[]).map((value) => ({ value, label: MAP_STYLE_LABEL[value] }))}
      />
      <Segmented
        label="Time of day"
        value={state.lighting}
        onChange={(lighting) => onChange({ lighting })}
        options={[
          { value: "day", label: LIGHTING_LABEL.day, icon: Sun },
          { value: "golden", label: "Golden", icon: Sunset },
          { value: "night", label: LIGHTING_LABEL.night, icon: Moon },
        ]}
      />
      {reliefSource !== "none" && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-medium text-white/80">
              <Mountain className="size-3.5" /> Relief
            </span>
            <span className="flex items-center gap-1.5">
              {reliefSource === "estimated" && <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-white/60">Estimated</span>}
              <span className="font-mono text-white/70">×{state.relief.toFixed(1)}</span>
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={3.5}
            step={0.1}
            value={state.relief}
            aria-label="Relief exaggeration"
            onChange={(event) => onChange({ relief: Number(event.target.value) })}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-[#ff5b4f]"
          />
        </div>
      )}
      <div className="flex gap-2">
        <Toggle checked={state.labels} onChange={(labels) => onChange({ labels })} icon={Tag} label="Names" />
        <Toggle checked={state.trails} onChange={(trails) => onChange({ trails })} icon={Route} label="Trails" />
      </div>
    </div>
  );
}

function NavButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex size-9 items-center justify-center rounded-xl text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
    >
      {children}
    </button>
  );
}

export function NavControls({
  azimuth,
  pitch,
  onZoom,
  onResetNorth,
  onTilt,
  onReset,
}: {
  azimuth: number;
  pitch: number;
  onZoom: (factor: number) => void;
  onResetNorth: () => void;
  onTilt: () => void;
  onReset: () => void;
}) {
  return (
    <div className={cn(GLASS, "flex flex-col items-center gap-0.5 p-1")}>
      <NavButton label="Zoom in" onClick={() => onZoom(0.55)}>
        <Plus className="size-4" />
      </NavButton>
      <NavButton label="Zoom out" onClick={() => onZoom(1.8)}>
        <Minus className="size-4" />
      </NavButton>
      <div className="my-0.5 h-px w-6 bg-white/10" />
      <NavButton label="Face north" onClick={onResetNorth}>
        <Compass className="size-4 transition-transform" style={{ transform: `rotate(${-azimuth}deg)` }} />
      </NavButton>
      <NavButton label={pitch > 70 ? "Tilt the view" : pitch > 38 ? "Lower the camera" : "Look straight down"} onClick={onTilt}>
        <span className="text-[10px] font-bold tracking-tight">{pitch > 70 ? "2D" : pitch > 38 ? "3D" : "LOW"}</span>
      </NavButton>
      <NavButton label="Reset the view" onClick={onReset}>
        <RotateCcw className="size-4" />
      </NavButton>
    </div>
  );
}

export function CoordinateReadout({ cursor }: { cursor: { x: number; y: number; altitude: number } | null }) {
  return (
    <div className={cn(GLASS, "flex items-center gap-3 px-3 py-1.5 font-mono text-[11px] text-white/75")}>
      {cursor ? (
        <>
          <span>
            X <b className="text-white">{cursor.x.toFixed(0)}</b>
          </span>
          <span>
            Y <b className="text-white">{cursor.y.toFixed(0)}</b>
          </span>
          <span>
            Z <b className="text-white">{cursor.altitude.toFixed(0)} m</b>
          </span>
        </>
      ) : (
        <span className="text-white/50">Move over the map for coordinates</span>
      )}
    </div>
  );
}

function PlayerRow({ player, selected, onSelect }: { player: LivePlayerState; selected: boolean; onSelect: () => void }) {
  const Icon = STATUS_ICON[player.status];
  const vehicle = formatGtaModelName(getGtaModel(player.vehicle?.model, "vehicles"));
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
          selected ? "bg-primary/20 ring-1 ring-primary/50" : "hover:bg-white/8"
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/8" style={{ color: STATUS_COLOR[player.status] }}>
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{player.name}</span>
          <span className="block truncate text-[11px] text-white/55">
            {player.status === "IN_VEHICLE" && vehicle ? vehicle : STATUS_LABEL[player.status]}
          </span>
        </span>
        <span className="font-mono text-[11px] text-white/45">{player.ping} ms</span>
      </button>
    </li>
  );
}

function Stat({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/6 px-2.5 py-2">
      <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-white/50">
        <Icon className="size-3" /> {label}
      </p>
      <p className="mt-0.5 text-sm font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export function PlayerPanel({
  players,
  total,
  search,
  onSearch,
  selectedId,
  followId,
  onSelect,
  onFollow,
  onClose,
}: {
  players: LivePlayerState[];
  total: number;
  search: string;
  onSearch: (value: string) => void;
  selectedId: number | null;
  followId: number | null;
  onSelect: (id: number | null) => void;
  onFollow: (id: number | null) => void;
  onClose: () => void;
}) {
  const selected = players.find((player) => player.id === selectedId) ?? null;
  return (
    <div className={cn(GLASS, "flex max-h-full w-72 flex-col overflow-hidden")}>
      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2.5">
        <Users className="size-4 text-primary" />
        <p className="flex-1 text-sm font-semibold">
          Players <span className="font-normal text-white/50">{total}</span>
        </p>
        <button type="button" aria-label="Hide the player list" onClick={onClose} className="rounded-lg p-1 text-white/60 hover:bg-white/10 hover:text-white">
          <X className="size-4" />
        </button>
      </div>
      <div className="relative border-b border-white/10 p-2">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-white/45" />
        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="Find a player"
          aria-label="Find a player"
          className="h-8 w-full rounded-lg border border-white/10 bg-white/6 pl-8 pr-2 text-xs text-white outline-none placeholder:text-white/40 focus-visible:border-primary/60"
        />
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {players.map((player) => (
          <PlayerRow key={player.id} player={player} selected={player.id === selectedId} onSelect={() => onSelect(player.id === selectedId ? null : player.id)} />
        ))}
        {players.length === 0 && (
          <li className="px-3 py-6 text-center text-xs text-white/50">{total === 0 ? "Nobody is online right now." : "No player matches."}</li>
        )}
      </ul>
      {selected && (
        <div className="space-y-2 border-t border-white/10 p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-sm font-semibold">{selected.name}</p>
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] uppercase tracking-wide" style={{ color: STATUS_COLOR[selected.status] }}>
              {STATUS_LABEL[selected.status]}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <Stat icon={Heart} label="Health" value={`${Math.round(selected.health)}`} />
            <Stat icon={Wifi} label="Ping" value={`${selected.ping} ms`} />
            <Stat icon={Car} label="Speed" value={selected.speed === undefined ? "–" : `${(selected.speed * 3.6).toFixed(0)} km/h`} />
          </div>
          <p className="font-mono text-[11px] text-white/55">
            {selected.position.x.toFixed(0)}, {selected.position.y.toFixed(0)}, {selected.position.z.toFixed(0)}
          </p>
          <Button
            size="sm"
            variant="outline"
            className={cn(
              "w-full rounded-xl border-white/15 text-white",
              followId === selected.id ? "border-primary/60 bg-primary hover:bg-primary/90" : "bg-transparent hover:bg-white/10"
            )}
            onClick={() => onFollow(followId === selected.id ? null : selected.id)}
          >
            <LocateFixed className="size-4" /> {followId === selected.id ? "Following" : "Follow"}
          </Button>
        </div>
      )}
    </div>
  );
}
