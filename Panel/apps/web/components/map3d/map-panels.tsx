"use client";

import {
  Car,
  Compass,
  Flame,
  Footprints,
  Minus,
  Mountain,
  Navigation2,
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
  X,
  type LucideIcon,
} from "lucide-react";

import { formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import type { HeightSource } from "@/lib/map3d/heightfield";
import { LIGHTING_LABEL, type LightingPreset } from "@/lib/map3d/lighting";
import { STATUS_COLOR } from "@/lib/map3d/player-layer";
import { MAP_STYLE_LABEL, type MapStyle } from "@/lib/map3d/world";
import type { LivePlayerState } from "@/lib/types";
import { cn } from "@/lib/utils";

export const GLASS = "rounded-xl border border-border bg-popover/90 text-popover-foreground shadow-2xl shadow-black/40 backdrop-blur-md";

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
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-secondary p-1">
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
              "flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
              active ? "bg-primary text-primary-foreground shadow" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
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
        "flex min-w-0 items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        checked ? "border-primary/60 bg-primary/15 text-foreground" : "border-border bg-secondary text-muted-foreground hover:bg-accent hover:text-accent-foreground"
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
  /** The fan in front of each dot that shows which way the player faces. */
  heading: boolean;
  /** Metres within which players count as one hotspot; 0 turns it off. */
  hotspot: number;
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
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <Mountain className="size-3.5" /> Relief
            </span>
            <span className="flex items-center gap-1.5">
              {reliefSource === "estimated" && <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">Estimated</span>}
              <span className="font-mono text-muted-foreground">×{state.relief.toFixed(1)}</span>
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
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-input accent-primary"
          />
        </div>
      )}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <Flame className="size-3.5 text-primary" /> Hotspots
          </span>
          <span className="font-mono text-muted-foreground">{state.hotspot === 0 ? "off" : `${state.hotspot} m`}</span>
        </div>
        <input
          type="range"
          min={0}
          max={300}
          step={10}
          value={state.hotspot}
          aria-label="Hotspot radius"
          onChange={(event) => onChange({ hotspot: Number(event.target.value) })}
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-input accent-primary"
        />
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <Toggle checked={state.labels} onChange={(labels) => onChange({ labels })} icon={Tag} label="Names" />
        <Toggle checked={state.trails} onChange={(trails) => onChange({ trails })} icon={Route} label="Trails" />
        <Toggle checked={state.heading} onChange={(heading) => onChange({ heading })} icon={Navigation2} label="Facing" />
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
      className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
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
      <div className="my-0.5 h-px w-6 bg-border" />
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
    <div className={cn(GLASS, "flex items-center gap-3 px-3 py-1.5 font-mono text-[11px] text-muted-foreground")}>
      {cursor ? (
        <>
          <span>
            X <b className="text-foreground">{cursor.x.toFixed(0)}</b>
          </span>
          <span>
            Y <b className="text-foreground">{cursor.y.toFixed(0)}</b>
          </span>
          <span>
            Z <b className="text-foreground">{cursor.altitude.toFixed(0)} m</b>
          </span>
        </>
      ) : (
        <span className="text-muted-foreground/70">Move over the map for coordinates</span>
      )}
    </div>
  );
}

function PlayerRow({ player, selected, grouped, onSelect }: { player: LivePlayerState; selected: boolean; grouped: boolean; onSelect: () => void }) {
  const Icon = STATUS_ICON[player.status];
  const vehicle = formatGtaModelName(getGtaModel(player.vehicle?.model, "vehicles"));
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
          selected ? "bg-primary/15 ring-1 ring-primary/50" : "hover:bg-accent"
        )}
      >
        <span
          className={cn("flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary", grouped && "ring-2 ring-destructive/80")}
          style={{ color: STATUS_COLOR[player.status] }}
        >
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{player.name}</span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {player.status === "IN_VEHICLE" && vehicle ? vehicle : STATUS_LABEL[player.status]}
            {grouped && <span className="text-destructive"> · with others</span>}
          </span>
        </span>
        <span className="font-mono text-[11px] text-muted-foreground/70">{player.ping} ms</span>
      </button>
    </li>
  );
}

export function PlayerPanel({
  players,
  total,
  hotspots,
  groupedIds,
  search,
  onSearch,
  selectedId,
  onSelect,
  onClose,
}: {
  players: LivePlayerState[];
  total: number;
  hotspots: number;
  groupedIds: Set<number>;
  search: string;
  onSearch: (value: string) => void;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  onClose: () => void;
}) {
  return (
    <div className={cn(GLASS, "flex max-h-full w-72 flex-col overflow-hidden")}>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <Users className="size-4 text-primary" />
        <p className="flex-1 text-sm font-semibold">
          Players <span className="font-normal text-muted-foreground">{total}</span>
        </p>
        {hotspots > 0 && (
          <span className="flex items-center gap-1 rounded-md bg-destructive/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-destructive">
            <Flame className="size-3" /> {hotspots}
          </span>
        )}
        <button type="button" aria-label="Hide the player list" onClick={onClose} className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground">
          <X className="size-4" />
        </button>
      </div>
      <div className="relative border-b border-border p-2">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="Find a player"
          aria-label="Find a player"
          className="h-8 w-full rounded-lg border border-input bg-secondary pl-8 pr-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
        />
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {players.map((player) => (
          <PlayerRow key={player.id} player={player} selected={player.id === selectedId} grouped={groupedIds.has(player.id)} onSelect={() => onSelect(player.id === selectedId ? null : player.id)} />
        ))}
        {players.length === 0 && (
          <li className="px-3 py-6 text-center text-xs text-muted-foreground">{total === 0 ? "Nobody is online right now." : "No player matches."}</li>
        )}
      </ul>
    </div>
  );
}
