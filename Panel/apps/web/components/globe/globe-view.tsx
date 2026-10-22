"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import "@/components/globe/globe.css";

import { Loader2, Minus, Plus, RotateCcw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/globe/confirm-dialog";
import { JoinedFromTile, LeftPlayerDock, WaitingPlayerDock } from "@/components/globe/globe-dock";
import { RecentJoins } from "@/components/globe/recent-joins";
import { SettingsCard } from "@/components/globe/settings-card";
import { StatsCard } from "@/components/globe/stats-card";
import { GLASS } from "@/components/map3d/map-panels";
import { PlayerDock } from "@/components/map3d/player-dock";
import { ApiError } from "@/lib/api/client";
import { confirmCopy, sameCountrySet, toggleCountry } from "@/lib/globe/countries";
import { GlobeEngine } from "@/lib/globe/engine";
import { recentJoins } from "@/lib/globe/feed";
import { useGlobe, useGlobeStats, useLicense, useLivePlayers, useSaveAllowedCountries, useServerInfo } from "@/lib/queries";
import type { GlobePlayer } from "@/lib/types";
import { cn } from "@/lib/utils";

function hasWebGl(): boolean {
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch {
    return false;
  }
}

const ZOOM_BUTTON = "grid size-[34px] place-items-center text-white/80 not-first:border-t not-first:border-white/10 hover:bg-white/10 hover:text-white";

type Phase ={ kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string };

/** The selected player: the window opens only after the globe has flown there. */
type Selection = { license: string; open: boolean };

/**
 * Where the players join from. The map, the circles and the country picker live in GlobeEngine; this
 * component owns the data, the cards around the map and the allowed-countries settings.
 */
export function GlobeView({ licenseId }: { licenseId: string }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const vpnRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GlobeEngine | null>(null);
  const [supported] = useState(() => (typeof document === "undefined" ? true : hasWebGl()));
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });

  const globe = useGlobe(licenseId);
  const stats = useGlobeStats(licenseId).data;
  const livePlayers = useLivePlayers(licenseId).data;
  const license = useLicense(licenseId).data;
  const serverVersion = useServerInfo(licenseId).data?.version;
  const saveCountries = useSaveAllowedCountries(licenseId);

  const snapshot = globe.data;
  const canEdit = license?.viewerIsOwner === true || license?.viewerIsPlatformAdmin === true;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const offset = snapshot ? snapshot.now - globe.dataUpdatedAt : 0;
  const serverNow = now + offset;

  const allPlayers = snapshot?.players;
  const onlinePlayers = useMemo(() => (allPlayers ?? []).filter((player) => player.online), [allPlayers]);
  const recent = useMemo(() => recentJoins(allPlayers ?? [], serverNow), [allPlayers, serverNow]);
  const saved = useMemo(() => new Set(snapshot?.allowedCountries ?? []), [snapshot?.allowedCountries]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const selectionToken = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [statsFolded, setStatsFolded] = useState(false);
  const foldedBeforeSettings = useRef(false);
  const picking = settingsOpen && canEdit;
  const dirty = !sameCountrySet(draft, saved);

  const selectedPlayer = selection ? allPlayers?.find((player) => player.license === selection.license) : undefined;
  const dockVisible = Boolean(selection?.open && selectedPlayer);

  const selectPlayer = useCallback(
    (player: GlobePlayer) => {
      const engine = engineRef.current;
      if (!engine || picking) return;
      const token = ++selectionToken.current;
      setSelection({ license: player.license, open: false });
      engine.focus(player.lat, player.lon, () => {
        if (token !== selectionToken.current) return;
        setSelection((current) => (current && current.license === player.license ? { ...current, open: true } : current));
      });
    },
    [picking]
  );

  const closeDock = useCallback(() => {
    selectionToken.current += 1;
    setSelection(null);
    engineRef.current?.releaseFocus();
  }, []);

  const openSettings = () => {
    if (dockVisible || selection) closeDock();
    foldedBeforeSettings.current = statsFolded;
    setStatsFolded(true);
    setDraft(new Set(saved));
    setSettingsOpen(true);
  };

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setConfirming(false);
    setStatsFolded(foldedBeforeSettings.current);
  }, []);

  const handlers = useRef<{ select: (license: string) => void; country: (code: string) => void }>({
    select: () => undefined,
    country: () => undefined,
  });
  useEffect(() => {
    handlers.current = {
      select: (target) => {
        const player = allPlayers?.find((entry) => entry.license === target);
        if (player) selectPlayer(player);
      },
      country: (code) => {
        if (!picking) return;
        const { next, added } = toggleCountry(draft, code);
        setDraft(next);
        if (added) engineRef.current?.flashCountry(code);
      },
    };
  });

  useEffect(() => {
    if (!supported) return;
    const stage = stageRef.current;
    const map = mapRef.current;
    const markers = markersRef.current;
    const tip = tipRef.current;
    const vpn = vpnRef.current;
    if (!stage || !map || !markers || !tip || !vpn) return;
    const engine = new GlobeEngine(
      { stage, map, markers, tip, vpn },
      {
        onReady: () => setPhase({ kind: "ready" }),
        onError: (message) => setPhase({ kind: "error", message }),
        onSelect: (target) => handlers.current.select(target),
        onCountryClick: (code) => handlers.current.country(code),
      }
    );
    engineRef.current = engine;
    engine.init().catch((error: unknown) => {
      setPhase({ kind: "error", message: error instanceof Error ? error.message : "The globe could not start." });
    });
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [supported]);

  useEffect(() => engineRef.current?.setPlayers(onlinePlayers), [onlinePlayers]);
  useEffect(() => engineRef.current?.setClockOffset(offset), [offset]);
  useEffect(() => engineRef.current?.setSelected(selection?.license ?? null), [selection?.license]);
  useEffect(() => engineRef.current?.setAllowed([...saved]), [saved]);
  useEffect(() => engineRef.current?.setDraft([...draft]), [draft]);
  useEffect(() => engineRef.current?.setPicking(picking), [picking]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (confirming) setConfirming(false);
      else if (settingsOpen) closeSettings();
      else if (selection) closeDock();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirming, settingsOpen, selection, closeSettings, closeDock]);

  const save = () => {
    saveCountries.mutate([...draft], {
      onSuccess: ({ allowedCountries }) => {
        toast.success(
          allowedCountries.length
            ? `Saved: only ${allowedCountries.length} ${allowedCountries.length === 1 ? "country" : "countries"} can join`
            : "Saved: players from every country can join"
        );
        closeSettings();
      },
      onError: (error) => {
        setConfirming(false);
        toast.error(error instanceof ApiError && error.status === 403 ? "Only the server owner can change this" : "Could not save the allowed countries");
      },
    });
  };

  const zoom = (action: "in" | "out" | "home") => {
    const engine = engineRef.current;
    if (action === "in") engine?.zoomIn();
    else if (action === "out") engine?.zoomOut();
    else engine?.goHome();
  };

  const liveState = selectedPlayer?.online
    ? livePlayers?.find(
        (entry) =>
          entry.id === selectedPlayer.serverId
          && entry.license === selectedPlayer.license
          && entry.connectionEpoch === selectedPlayer.connectionEpoch
          && entry.resourceBootId === selectedPlayer.resourceBootId
      )
    : undefined;

  if (!supported) {
    return (
      <div className="flex h-full items-center justify-center rounded-2xl border bg-card/60 p-8 text-center">
        <div className="max-w-sm space-y-2">
          <TriangleAlert className="mx-auto size-8 text-muted-foreground" />
          <p className="font-medium">The globe needs WebGL 2</p>
          <p className="text-sm text-muted-foreground">Turn on hardware acceleration in your browser, or open the panel in a current Chrome, Edge or Firefox.</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={stageRef} className={cn("@container gl-stage relative h-full w-full overflow-hidden rounded-2xl border bg-[oklch(.1_.012_355)]", picking && "picking")}>
      {/* MapLibre's own stylesheet sets position: relative on its container, which beats a utility class; the wrapper carries the absolute fill. */}
      <div className="absolute inset-0">
        <div ref={mapRef} className="h-full w-full" />
      </div>
      <div ref={markersRef} className="pointer-events-none absolute inset-0 overflow-hidden" />

      <div
        className={cn(
          "absolute top-4 right-4 z-[5] flex max-h-[calc(100%-50px)] w-[292px] flex-col gap-3 transition-[opacity,transform] duration-300 @max-4xl:hidden",
          dockVisible && "pointer-events-none translate-x-3.5 opacity-0"
        )}
      >
        <StatsCard
          stats={stats}
          players={allPlayers ?? []}
          folded={statsFolded}
          onToggleFold={() => setStatsFolded((value) => !value)}
          settingsOpen={settingsOpen}
          restrictionActive={saved.size > 0}
          onToggleSettings={() => (settingsOpen ? closeSettings() : openSettings())}
        />
        {settingsOpen && (
          <SettingsCard
            canEdit={canEdit}
            loaded={phase.kind === "ready"}
            draft={settingsOpen && canEdit ? draft : saved}
            dirty={dirty}
            onRemove={(code) => setDraft((current) => toggleCountry(current, code).next)}
            onDiscard={closeSettings}
            onSave={() => setConfirming(true)}
          />
        )}
      </div>

      <RecentJoins players={recent} serverNow={serverNow} stageRef={stageRef} onPick={selectPlayer} />

      <div
        className={cn(
          "absolute top-4 right-4 bottom-9 z-[6] w-[26rem] max-w-[calc(100%-2rem)] transition-[opacity,transform] duration-300",
          dockVisible ? "opacity-100" : "pointer-events-none translate-x-6 opacity-0"
        )}
      >
        {dockVisible && selectedPlayer && (
          liveState ? (
            <PlayerDock
              licenseId={licenseId}
              player={liveState}
              onBack={closeDock}
              backLabel="Globe"
              showCoordinates={false}
              className="h-full"
              extra={<JoinedFromTile player={selectedPlayer} serverNow={serverNow} />}
            />
          ) : selectedPlayer.online ? (
            <WaitingPlayerDock player={selectedPlayer} serverNow={serverNow} onBack={closeDock} />
          ) : (
            <LeftPlayerDock player={selectedPlayer} serverNow={serverNow} onBack={closeDock} />
          )
        )}
      </div>

      <div
        className={cn(
          GLASS,
          "absolute bottom-[34px] z-[5] flex flex-col overflow-hidden rounded-xl transition-[right] duration-300",
          dockVisible ? "right-[444px] @max-3xl:right-4" : "right-4"
        )}
      >
        <button type="button" aria-label="Zoom in" onClick={() => zoom("in")} className={ZOOM_BUTTON}>
          <Plus className="size-[15px]" />
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoom("out")} className={ZOOM_BUTTON}>
          <Minus className="size-[15px]" />
        </button>
        <button type="button" aria-label="Reset view" onClick={() => zoom("home")} className={ZOOM_BUTTON}>
          <RotateCcw className="size-[15px]" />
        </button>
      </div>

      <div ref={tipRef} className={cn(GLASS, "gl-tip")} />
      <div ref={vpnRef} role="status" className={cn(GLASS, "gl-vpnnote")} />

      {confirming && (
        <ConfirmDialog
          copy={confirmCopy(draft, serverVersion)}
          countries={draft}
          saving={saveCountries.isPending}
          onCancel={() => setConfirming(false)}
          onConfirm={save}
        />
      )}

      {phase.kind === "loading" && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/55">
          <div className={cn(GLASS, "flex items-center gap-3 px-4 py-3 text-sm")}>
            <Loader2 className="size-4 animate-spin text-primary" /> Loading the globe
          </div>
        </div>
      )}
      {phase.kind === "error" && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 p-6 text-center">
          <div className="max-w-sm space-y-2">
            <TriangleAlert className="mx-auto size-8 text-primary" />
            <p className="font-medium">The globe stopped</p>
            <p className="text-sm text-white/60">{phase.message}</p>
          </div>
        </div>
      )}
    </div>
  );
}
