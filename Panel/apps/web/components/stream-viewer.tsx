"use client";

import { useEffect, useRef, useState } from "react";
import { VideoOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { StreamPlayerActions } from "@/components/stream-player-actions";
import { StreamPlayerStats } from "@/components/stream-player-stats";
import { useStreamViewer } from "@/lib/webrtc/use-stream-viewer";

const STREAM_METRIC_REFRESH_MS = 3_000;
const STREAM_REFRESH_HINT_DELAY_MS = 10_000;

function StreamConnectingPlaceholder() {
  const [showRefreshHint, setShowRefreshHint] = useState(false);

  useEffect(() => {
    const hintTimer = window.setTimeout(
      () => setShowRefreshHint(true),
      STREAM_REFRESH_HINT_DELAY_MS
    );

    return () => window.clearTimeout(hintTimer);
  }, []);

  return (
    <div className="flex flex-col items-center gap-3" role="status" aria-live="polite">
      <span
        aria-hidden="true"
        className="size-12 animate-spin rounded-full border-[3px] border-red-500/20 border-t-red-500"
      />
      <span className="text-sm font-medium text-white/70">
        {showRefreshHint ? "Please refresh the panel." : "Connecting, please wait"}
      </span>
    </div>
  );
}

function displayableFps(fps: number | undefined): number | null {
  return typeof fps === "number" && Number.isFinite(fps)
    ? Math.max(1, Math.min(1_000, Math.round(fps)))
    : null;
}

function displayablePing(ping: number): number {
  return Number.isFinite(ping) ? Math.max(0, Math.round(ping)) : 0;
}

export function StreamViewer({
  licenseId,
  playerId,
  playerLicense,
  connectionEpoch,
  resourceBootId,
  playerName,
  fps,
  ping,
  large = false,
}: {
  licenseId: string;
  playerId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  playerName: string;
  fps?: number;
  ping: number;
  /** True when this is the only active stream - fills most of the page instead of sitting in a
   *  fixed 16:9 grid cell. */
  large?: boolean;
}) {
  const { stream, status } = useStreamViewer(
    licenseId,
    { playerId, playerLicense, connectionEpoch, resourceBootId },
    true
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const latestFpsRef = useRef(displayableFps(fps));
  const latestPingRef = useRef(displayablePing(ping));
  const [displayedFps, setDisplayedFps] = useState<number | null>(() => displayableFps(fps));
  const [displayedPing, setDisplayedPing] = useState(() => displayablePing(ping));
  const shouldShowVideo = Boolean(stream && status !== "disconnected" && status !== "error");

  useEffect(() => {
    latestFpsRef.current = displayableFps(fps);
  }, [fps]);

  useEffect(() => {
    latestPingRef.current = displayablePing(ping);
  }, [ping]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    video.srcObject = stream;
    if (stream) {
      video.play().catch((err) => console.warn("[Wails/stream-viewer] video.play() failed:", err));
    }

    return () => {
      video.srcObject = null;
    };
  }, [stream, status]);

  useEffect(() => {
    const metricTimer = window.setInterval(() => {
      setDisplayedFps(latestFpsRef.current);
      setDisplayedPing(latestPingRef.current);
    }, STREAM_METRIC_REFRESH_MS);

    return () => window.clearInterval(metricTimer);
  }, []);

  return (
    <Card className="p-0">
      <CardContent
        className={
          "relative flex items-center justify-center bg-black/50 p-0 " +
          (large ? "h-[70vh] min-h-80 w-full" : "aspect-video")
        }
      >
        {shouldShowVideo ? (
          <video ref={videoRef} autoPlay playsInline muted className="h-full w-full object-cover" />
        ) : status === "connecting" ? (
          <StreamConnectingPlaceholder />
        ) : (
          <VideoOff className="size-6 text-muted-foreground/40" />
        )}
        <div className="absolute left-2 top-2 z-10 flex items-center gap-2 rounded-none border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] font-semibold tabular-nums shadow-sm backdrop-blur-sm">
          <span className="text-emerald-400">FPS {displayedFps ?? "—"}</span>
          <span aria-hidden="true" className="h-3 w-px bg-white/15" />
          <span className="text-orange-400">Ping {displayedPing} ms</span>
        </div>
        <StreamPlayerActions
          licenseId={licenseId}
          player={{
            id: playerId,
            license: playerLicense,
            connectionEpoch,
            resourceBootId,
            name: playerName,
          }}
        />
        <div className="absolute right-2 top-2 z-20 flex items-center gap-1">
          <StreamPlayerStats
            licenseId={licenseId}
            player={{
              id: playerId,
              license: playerLicense,
              connectionEpoch,
              resourceBootId,
              name: playerName,
            }}
          />
          <Badge
            variant="outline"
            className={
              "rounded-none bg-black/55 backdrop-blur-sm " +
              (status === "connected" ? "border-primary/50 text-primary" : "border-muted-foreground/30 text-muted-foreground")
            }
          >
            {status === "connected" ? "● LIVE" : status === "connecting" ? "Connecting…" : status === "error" ? "Error" : "Disconnected"}
          </Badge>
        </div>
        <span className="absolute bottom-2 left-2 z-10 max-w-[calc(100%_-_7rem)] truncate rounded-none border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] font-medium shadow-sm backdrop-blur-sm">
          {playerName}
        </span>
      </CardContent>
    </Card>
  );
}
