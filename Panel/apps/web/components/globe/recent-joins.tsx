"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

import { Flag } from "@/components/globe/flag";
import { FoldBody, FoldButton } from "@/components/globe/fold";
import { GLASS } from "@/components/map3d/map-panels";
import { countryName } from "@/lib/globe/countries";
import { timeAgo } from "@/lib/globe/feed";
import type { GlobePlayer } from "@/lib/types";
import { cn } from "@/lib/utils";

type Slot = "top" | "bottom";
const GAP = 16;
const STORAGE_KEY = "wails-globe-recent-joins";

function loadSlot(): Slot {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "top" ? "top" : "bottom";
  } catch {
    return "bottom";
  }
}

type Drag = {
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  started: boolean;
  originLeft: number;
  originTop: number;
  width: number;
  height: number;
  x: number;
  y: number;
};

/**
 * The players inside their own 15 minutes, newest first. The bar can be dragged to the top or the
 * bottom of the left side; two drop areas show where it will land, and it settles there on release.
 */
export function RecentJoins({
  players,
  serverNow,
  stageRef,
  onPick,
}: {
  players: GlobePlayer[];
  serverNow: number;
  stageRef: RefObject<HTMLElement | null>;
  onPick: (player: GlobePlayer) => void;
}) {
  const [slot, setSlot] = useState<Slot>(loadSlot);
  const [folded, setFolded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [settling, setSettling] = useState(false);
  const [hot, setHot] = useState<Slot | null>(null);
  const [zones, setZones] = useState<{ width: number; height: number; top: number; bottom: number } | null>(null);
  const card = useRef<HTMLElement>(null);
  const drag = useRef<Drag | null>(null);
  const settleTimer = useRef(0);

  const zoneTop = (stage: HTMLElement, height: number) => ({ top: GAP, bottom: stage.clientHeight - height - GAP });
  const nearest = (stage: HTMLElement, state: Drag): { slot: Slot; y: number } => {
    const targets = zoneTop(stage, state.height);
    const toTop = Math.hypot(state.x - GAP, state.y - targets.top);
    const toBottom = Math.hypot(state.x - GAP, state.y - targets.bottom);
    return toTop <= toBottom ? { slot: "top", y: targets.top } : { slot: "bottom", y: targets.bottom };
  };

  const begin = (event: PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    const element = card.current;
    if (!stage || !element || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    const stageBox = stage.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    // The stage border sits outside the positioning box of its absolutely positioned children.
    const borderX = stage.clientLeft;
    const borderY = stage.clientTop;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - box.left,
      offsetY: event.clientY - box.top,
      started: false,
      originLeft: stageBox.left + borderX,
      originTop: stageBox.top + borderY,
      width: box.width,
      height: box.height,
      x: box.left - stageBox.left - borderX,
      y: box.top - stageBox.top - borderY,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const stage = stageRef.current;
    const element = card.current;
    if (!state || !stage || !element || event.pointerId !== state.pointerId) return;
    if (!state.started) {
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 5) return;
      state.started = true;
      window.clearTimeout(settleTimer.current);
      setSettling(false);
      element.style.left = `${state.x}px`;
      element.style.top = `${state.y}px`;
      element.style.bottom = "auto";
      const targets = zoneTop(stage, state.height);
      setZones({ width: state.width, height: state.height, top: targets.top, bottom: targets.bottom });
      setDragging(true);
    }
    state.x = Math.min(Math.max(0, event.clientX - state.originLeft - state.offsetX), stage.clientWidth - state.width);
    state.y = Math.min(Math.max(0, event.clientY - state.originTop - state.offsetY), stage.clientHeight - state.height);
    element.style.left = `${state.x}px`;
    element.style.top = `${state.y}px`;
    setHot(nearest(stage, state).slot);
  };

  const end = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const stage = stageRef.current;
    const element = card.current;
    if (!state || !stage || !element || event.pointerId !== state.pointerId) return;
    drag.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    if (!state.started) return;
    const target = nearest(stage, state);
    try {
      window.localStorage.setItem(STORAGE_KEY, target.slot);
    } catch {
      // The position is a convenience, not state.
    }
    setSettling(true);
    setDragging(false);
    setHot(null);
    element.style.left = `${GAP}px`;
    element.style.top = `${target.y}px`;
    settleTimer.current = window.setTimeout(() => {
      element.style.left = element.style.top = element.style.bottom = "";
      setSlot(target.slot);
      setSettling(false);
      setZones(null);
    }, 340);
  };

  const pick = (player: GlobePlayer) => onPick(player);
  const onKey = (event: KeyboardEvent<HTMLLIElement>, player: GlobePlayer) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      pick(player);
    }
  };

  const zone = (which: Slot) =>
    zones && (
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute left-4 z-[4] rounded-2xl border-[1.5px] border-dashed transition-[opacity,border-color,background-color] duration-200",
          dragging ? "opacity-100" : "opacity-0",
          hot === which ? "border-[oklch(.66_.17_27)] bg-[oklch(.5_.17_26/.14)]" : "border-white/22 bg-white/3"
        )}
        style={{ top: zones[which], width: zones.width, height: zones.height }}
      />
    );

  return (
    <>
      {zone("top")}
      {zone("bottom")}
      <section
        ref={card}
        aria-label="Recent joins"
        className={cn(
          GLASS,
          "absolute left-4 z-[5] w-[300px] max-w-[calc(100%-2rem)] px-3 pt-3",
          folded ? "pb-3" : "pb-1.5",
          slot === "top" ? "top-4" : "bottom-4",
          dragging && "z-[8] scale-[1.015] shadow-[0_30px_60px_rgba(0,0,0,.65)] transition-[transform,box-shadow] duration-150",
          settling && "transition-[left,top,box-shadow,transform] duration-300 ease-[cubic-bezier(.2,.8,.2,1)]"
        )}
      >
        <div
          className={cn("flex touch-none items-center justify-between gap-2.5", dragging ? "cursor-grabbing" : "cursor-grab")}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <h3 className="mr-auto text-xs font-medium text-white/60">Recent joins</h3>
          <FoldButton folded={folded} label="recent joins" upWhenOpen={slot === "top"} onToggle={() => setFolded((value) => !value)} />
        </div>
        <FoldBody folded={folded}>
          <ul className="gl-feed-scroll -mx-1.5 mt-1.5 max-h-[196px] list-none overflow-y-auto px-1.5">
            {players.length === 0 && (
              <li className="py-3 text-xs leading-snug text-white/60">No new joins yet. Players stay on this list for 15 minutes after they join.</li>
            )}
            {players.map((player) => (
              <li
                key={`${player.license}:${player.joinedAt}`}
                role="button"
                tabIndex={0}
                title={player.online ? "Show on the globe" : "Show where they joined from"}
                onClick={() => pick(player)}
                onKeyDown={(event) => onKey(event, player)}
                className="gl-slide -mx-1.5 grid cursor-pointer grid-cols-[26px_1fr_auto] items-center gap-x-2.5 border-t border-white/6 px-1.5 py-[7px] text-[12.5px] first:border-t-0 hover:bg-white/6 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/60"
              >
                <Flag code={player.country} />
                <div className="min-w-0">
                  <b className="block truncate font-medium">{player.name}</b>
                  <span className="text-[11.5px] text-white/60">{countryName(player.country)}</span>
                </div>
                <time className="text-right font-mono text-[11px] text-white/60">
                  {timeAgo(serverNow, player.joinedAt)}
                  {!player.online && <span className="block text-white/40">left</span>}
                </time>
              </li>
            ))}
          </ul>
        </FoldBody>
      </section>
    </>
  );
}
