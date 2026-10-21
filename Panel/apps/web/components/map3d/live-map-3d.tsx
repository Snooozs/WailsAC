"use client";

import { Layers, Loader2, TriangleAlert, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { CoordinateReadout, GLASS, LayerPanel, NavControls, PlayerPanel, type LayerState } from "@/components/map3d/map-panels";
import { Map3DEngine, type CameraInfo, type CursorInfo, type EngineStatus, type PlayerView } from "@/lib/map3d/engine";
import type { LivePlayerState } from "@/lib/types";
import { cn } from "@/lib/utils";

const DEFAULT_LAYERS: LayerState = { style: "satelite", lighting: "day", relief: 1.4, labels: true, trails: true };

function hasWebGl(): boolean {
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch {
    return false;
  }
}

function toView(player: LivePlayerState): PlayerView {
  return {
    id: player.id,
    name: player.name,
    x: player.position.x,
    y: player.position.y,
    z: player.position.z,
    heading: player.heading,
    status: player.status,
  };
}

/** A FiveM source id is reused after a disconnect, so a selection is the id together with the license behind it. */
type Selection = { id: number; license: string };

export function LiveMap3D({ players }: { players: LivePlayerState[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Map3DEngine | null>(null);
  const [supported] = useState(() => (typeof document === "undefined" ? true : hasWebGl()));
  const [status, setStatus] = useState<EngineStatus>({ phase: "loading", tilesLoaded: 0, tilesPending: 0, relief: "none" });
  const [camera, setCamera] = useState<CameraInfo>({ azimuth: 0, pitch: 52, distance: 15500 });
  const [cursor, setCursor] = useState<CursorInfo>(null);
  const [layers, setLayers] = useState<LayerState>(DEFAULT_LAYERS);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [following, setFollowing] = useState(false);
  const [search, setSearch] = useState("");
  const [showPlayers, setShowPlayers] = useState(true);
  const [showLayers, setShowLayers] = useState(true);

  const latest = useRef({ layers, players });
  useEffect(() => {
    latest.current = { layers, players };
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !supported) return;
    const engine = new Map3DEngine(container, {
      onStatus: setStatus,
      onCamera: setCamera,
      onCursor: setCursor,
      onSelect: (id) => {
        const player = id === null ? undefined : latest.current.players.find((entry) => entry.id === id);
        setSelection(player ? { id: player.id, license: player.license } : null);
      },
    });
    engineRef.current = engine;
    const { layers: initial, players: initialPlayers } = latest.current;
    engine.setLighting(initial.lighting);
    engine.setExaggeration(initial.relief);
    engine.setLabels(initial.labels);
    engine.setTrails(initial.trails);
    engine.setPlayers(initialPlayers.map(toView));
    engine
      .init()
      .then(() => engine.setStyle(latest.current.layers.style))
      .catch((error: unknown) => {
        setStatus({ phase: "error", message: error instanceof Error ? error.message : "The map could not start.", tilesLoaded: 0, tilesPending: 0, relief: "none" });
      });
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [supported]);

  const selectedId = selection && players.some((player) => player.id === selection.id && player.license === selection.license) ? selection.id : null;
  const followId = following ? selectedId : null;

  useEffect(() => engineRef.current?.setPlayers(players.map(toView)), [players]);
  useEffect(() => engineRef.current?.setStyle(layers.style), [layers.style]);
  useEffect(() => engineRef.current?.setLighting(layers.lighting), [layers.lighting]);
  useEffect(() => engineRef.current?.setExaggeration(layers.relief), [layers.relief]);
  useEffect(() => engineRef.current?.setLabels(layers.labels), [layers.labels]);
  useEffect(() => engineRef.current?.setTrails(layers.trails), [layers.trails]);
  useEffect(() => engineRef.current?.setSelected(selectedId), [selectedId]);
  useEffect(() => engineRef.current?.follow(followId), [followId]);

  const visiblePlayers = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? players.filter((player) => player.name.toLowerCase().includes(needle)) : players;
  }, [players, search]);

  const choose = (id: number | null) => {
    const player = id === null ? undefined : players.find((entry) => entry.id === id);
    setSelection(player ? { id: player.id, license: player.license } : null);
    if (!player || player.id !== selectedId) setFollowing(false);
    if (player) engineRef.current?.flyToPlayer(player.id);
  };

  if (!supported) {
    return (
      <div className="flex h-full items-center justify-center rounded-2xl border bg-card/60 p-8 text-center">
        <div className="max-w-sm space-y-2">
          <TriangleAlert className="mx-auto size-8 text-muted-foreground" />
          <p className="font-medium">The 3D map needs WebGL 2</p>
          <p className="text-sm text-muted-foreground">Turn on hardware acceleration in your browser, or open the panel in a current Chrome, Edge or Firefox.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl border bg-black">
      <div ref={containerRef} className="absolute inset-0" />

      <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between gap-3 p-3">
        <div className="flex min-h-0 flex-1 items-start justify-between gap-3">
          <div className="pointer-events-auto flex flex-col gap-2">
            {showLayers ? (
              <LayerPanel state={layers} reliefSource={status.relief} onChange={(patch) => setLayers((current) => ({ ...current, ...patch }))} />
            ) : (
              <button type="button" aria-label="Show the map options" onClick={() => setShowLayers(true)} className={cn(GLASS, "flex size-10 items-center justify-center")}>
                <Layers className="size-4" />
              </button>
            )}
          </div>
          <div className="pointer-events-auto flex max-h-full min-h-0 flex-col items-end gap-2">
            {showPlayers ? (
              <PlayerPanel
                players={visiblePlayers}
                total={players.length}
                search={search}
                onSearch={setSearch}
                selectedId={selectedId}
                followId={followId}
                onSelect={choose}
                onFollow={(id) => setFollowing(id !== null)}
                onClose={() => setShowPlayers(false)}
              />
            ) : (
              <button type="button" aria-label="Show the player list" onClick={() => setShowPlayers(true)} className={cn(GLASS, "flex h-10 items-center gap-2 px-3 text-sm")}>
                <Users className="size-4" /> {players.length}
              </button>
            )}
          </div>
        </div>
        <div className="flex items-end justify-between gap-3">
          <div className="pointer-events-auto flex items-end gap-2">
            <NavControls
              azimuth={camera.azimuth}
              pitch={camera.pitch}
              onZoom={(factor) => engineRef.current?.zoomBy(factor)}
              onResetNorth={() => engineRef.current?.resetNorth()}
              onTilt={() => engineRef.current?.tiltTo(camera.pitch > 70 ? 52 : camera.pitch > 38 ? 24 : 89)}
              onReset={() => {
                setFollowing(false);
                engineRef.current?.resetView();
              }}
            />
            <CoordinateReadout cursor={cursor} />
          </div>
          <p className="pointer-events-none hidden text-[11px] text-white/40 md:block">Drag to pan · right-drag to rotate · scroll to zoom · double-click to fly there</p>
        </div>
      </div>

      {status.phase === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55">
          <div className={cn(GLASS, "flex items-center gap-3 px-4 py-3 text-sm")}>
            <Loader2 className="size-4 animate-spin text-primary" />
            Loading the terrain
            <span className="font-mono text-xs text-white/50">{status.tilesLoaded} tiles</span>
          </div>
        </div>
      )}
      {status.phase === "error" && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 p-6 text-center">
          <div className="max-w-sm space-y-2">
            <TriangleAlert className="mx-auto size-8 text-primary" />
            <p className="font-medium">The map stopped</p>
            <p className="text-sm text-white/60">{status.message}</p>
          </div>
        </div>
      )}
    </div>
  );
}
