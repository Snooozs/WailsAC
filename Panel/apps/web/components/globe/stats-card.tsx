"use client";

import { Settings } from "lucide-react";
import { useId, useState, type PointerEvent } from "react";

import { Flag } from "@/components/globe/flag";
import { FoldBody, FoldButton } from "@/components/globe/fold";
import { GLASS } from "@/components/map3d/map-panels";
import { countryName } from "@/lib/globe/countries";
import { CHART, STAT_VIEWS, chartRange, chartX, chartY, hourAt, hourLabel, linePath, seriesFor, sum, topCountries, type StatView } from "@/lib/globe/stats";
import type { GlobePlayer, GlobeStats } from "@/lib/types";
import { cn } from "@/lib/utils";

const VIEW_ORDER: StatView[] = ["players", "bans", "kicks"];

function HourlyChart({ view, data, starts, hover, onHover }: { view: StatView; data: number[]; starts: number[]; hover: number | null; onHover: (hour: number | null) => void }) {
  const gradient = useId();
  const color = STAT_VIEWS[view].color;
  const range = chartRange(view, data);
  const baseline = CHART.base;
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onHover(hourAt(((event.clientX - box.left) / box.width) * CHART.width));
  };
  return (
    <svg
      viewBox={`0 0 ${CHART.width} ${CHART.height}`}
      role="img"
      aria-label="Hourly values for the last 24 hours"
      className="mt-1 block h-auto w-full touch-none [&_text]:fill-white/45 [&_text]:font-mono [&_text]:text-[9px] [&_text]:font-medium"
      onPointerMove={move}
      onPointerLeave={() => onHover(null)}
    >
      {view !== "players" &&
        [0.5, 1].map((fraction) => {
          const y = baseline - fraction * (baseline - CHART.top);
          return <line key={fraction} x1={0} x2={CHART.width} y1={y} y2={y} stroke="rgba(255,255,255,.06)" strokeDasharray="2 3" />;
        })}
      {hover !== null && view === "bans" && (
        <rect x={chartX(hover) - 5.5} y={CHART.top - 4} width={11} height={baseline - CHART.top + 4} rx={3} fill="rgba(255,255,255,.07)" />
      )}
      {view === "players" && (
        <>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity={0.42} />
              <stop offset="1" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <path d={`${linePath(data, range)} L${chartX(23)} ${baseline} L${chartX(0)} ${baseline} Z`} fill={`url(#${gradient})`} />
          <path d={linePath(data, range)} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
          {hover !== null && (
            <>
              <line x1={chartX(hover)} x2={chartX(hover)} y1={CHART.top - 4} y2={baseline} stroke="rgba(255,255,255,.25)" />
              <circle cx={chartX(hover)} cy={chartY(data[hover] ?? 0, range)} r={3.6} fill={color} stroke="#fff" strokeWidth={1.4} />
            </>
          )}
        </>
      )}
      {view === "bans" &&
        data.map((value, index) => {
          const height = value ? Math.max(3, ((value - range.lo) / (range.hi - range.lo)) * (baseline - CHART.top)) : 1.6;
          return <rect key={index} x={chartX(index) - 3.4} y={baseline - height} width={6.8} height={height} rx={1.8} fill={color} opacity={value ? (hover === index ? 1 : 0.8) : 0.28} />;
        })}
      {view === "kicks" &&
        data.map((value, index) => {
          const cy = value ? chartY(value, range) : baseline - 1.5;
          const on = hover === index;
          return (
            <g key={index}>
              {value > 0 && <line x1={chartX(index)} x2={chartX(index)} y1={baseline} y2={cy} stroke={color} strokeWidth={1.4} opacity={on ? 1 : 0.55} />}
              <circle cx={chartX(index)} cy={cy} r={value ? (on ? 4.4 : 3.2) : 1.7} fill={value ? color : "none"} stroke={color} strokeWidth={value ? 0 : 1} opacity={value ? 1 : 0.5} />
            </g>
          );
        })}
      <line x1={0} x2={CHART.width} y1={baseline + 3} y2={baseline + 3} stroke="rgba(255,255,255,.2)" />
      {Array.from({ length: 24 }, (_, index) => {
        const long = index % 6 === 0 || index === 23;
        return (
          <line
            key={index}
            x1={chartX(index)}
            x2={chartX(index)}
            y1={baseline + 3}
            y2={baseline + (long ? 9 : 6.5)}
            stroke={`rgba(255,255,255,${hover === index ? 0.9 : long ? 0.4 : 0.25})`}
          />
        );
      })}
      {[0, 6, 12, 18].map((index) => (
        <text key={index} x={chartX(index)} y={baseline + 21} textAnchor={index === 0 ? "start" : "middle"}>
          {hourLabel(starts[index] ?? 0)}
        </text>
      ))}
      <text x={chartX(23)} y={baseline + 21} textAnchor="end">
        now
      </text>
    </svg>
  );
}

/**
 * Online players, bans and kicks over the last 24 hours, one view at a time. The hourly axis is the
 * same for all three; "Top countries" is the online players only, since neither bans nor kicks carry
 * a country.
 */
export function StatsCard({
  stats,
  players,
  folded,
  onToggleFold,
  settingsOpen,
  restrictionActive,
  onToggleSettings,
}: {
  stats: GlobeStats | undefined;
  players: GlobePlayer[];
  folded: boolean;
  onToggleFold: () => void;
  settingsOpen: boolean;
  restrictionActive: boolean;
  onToggleSettings: () => void;
}) {
  const [view, setView] = useState<StatView>("players");
  const [hover, setHover] = useState<number | null>(null);
  const meta = STAT_VIEWS[view];
  const data = seriesFor(stats, view);
  const starts = stats?.hours.map((hour) => hour.start) ?? [];
  const online = players.filter((player) => player.online).length;
  const total = view === "players" ? online : sum(data);
  const delta = view === "players" && stats ? `${stats.totals.players} joined in 24 h` : "";
  const countries = view === "players" ? topCountries(players) : [];
  const topCount = countries[0]?.count ?? 1;

  return (
    <aside className={cn(GLASS, "p-4")}>
      <div className="flex items-start justify-between gap-2.5">
        <div>
          <div className="text-xs text-white/60">{meta.label}</div>
          <div className="mt-0.5 flex items-baseline gap-2.5">
            <b className="text-4xl leading-[1.1] font-semibold tracking-tight">{total}</b>
            <span className="text-xs text-white/60">{delta}</span>
          </div>
        </div>
        <div className="-mt-1 -mr-1 flex flex-col gap-1">
          <FoldButton folded={folded} label="online players" upWhenOpen onToggle={onToggleFold} />
          <button
            type="button"
            onClick={onToggleSettings}
            aria-label="Server settings"
            aria-expanded={settingsOpen}
            title="Server settings"
            className={cn("relative grid size-7 place-items-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white", settingsOpen && "bg-white/10 text-white")}
          >
            <Settings className="size-[15px]" />
            {restrictionActive && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary ring-2 ring-black/70" />}
          </button>
        </div>
      </div>

      <FoldBody folded={folded}>
        <div role="tablist" aria-label="Statistic" className="mt-2.5 flex gap-0.5 rounded-[10px] bg-white/6 p-[3px]">
          {VIEW_ORDER.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={key === view}
              onClick={() => {
                setView(key);
                setHover(null);
              }}
              className={cn(
                "flex-1 rounded-[7px] px-2 py-1 text-[11.5px] font-medium whitespace-nowrap transition-colors",
                key === view ? "bg-white/13 text-white" : "text-white/60 hover:text-white"
              )}
            >
              {STAT_VIEWS[key].tab}
            </button>
          ))}
        </div>
        <div className="mt-3 flex min-h-4 items-baseline justify-between text-[11.5px] text-white/60">
          <span>Last 24 hours</span>
          <span className="font-mono text-[11px] font-medium text-white/90">{hover === null ? "" : `${hourLabel(starts[hover] ?? 0)} · ${data[hover] ?? 0} ${meta.unit}`}</span>
        </div>
        <HourlyChart view={view} data={data} starts={starts} hover={hover} onHover={setHover} />
        {view === "players" && (
          <>
            <div className="mt-3.5 text-xs text-white/60">Top countries</div>
            <div className="mt-3.5 flex flex-col gap-2 pb-1">
              {countries.length === 0 && <p className="text-xs text-white/50">Nobody is online right now.</p>}
              {countries.map((entry) => (
                <div key={entry.country} className="grid grid-cols-[26px_1fr_auto] items-center gap-x-2 gap-y-1 text-[12.5px]">
                  <Flag code={entry.country} />
                  <span className="truncate text-white/90">{countryName(entry.country)}</span>
                  <span className="font-mono text-[11.5px] font-medium text-white/60">{entry.percent}%</span>
                  <div className="col-span-2 col-start-2 h-1 overflow-hidden rounded-full bg-white/7">
                    <i className="block h-full rounded-[inherit] bg-gradient-to-r from-[oklch(.36_.12_20)] to-[oklch(.52_.16_24)]" style={{ width: `${(entry.count / topCount) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </FoldBody>
    </aside>
  );
}
