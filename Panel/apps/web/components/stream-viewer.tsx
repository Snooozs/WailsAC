"use client";

import { useEffect, useRef, useState } from "react";
import { VideoOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { StreamPlayerActions } from "@/components/stream-player-actions";
import { StreamPlayerStats } from "@/components/stream-player-stats";
import { useStreamViewer, type StreamFailure } from "@/lib/webrtc/use-stream-viewer";

const STREAM_METRIC_REFRESH_MS = 3_000;
const STREAM_RETRY_HINT_DELAY_MS = 10_000;

function StreamConnectingPlaceholder({ onRetry }: { onRetry: () => void }) {
  const [showRetry, setShowRetry] = useState(false);

  useEffect(() => {
    const hintTimer = window.setTimeout(() => setShowRetry(true), STREAM_RETRY_HINT_DELAY_MS);

    return () => window.clearTimeout(hintTimer);
  }, []);

  return (
    <div className="flex flex-col items-center gap-3" role="status" aria-live="polite">
      <span
        aria-hidden="true"
        className="size-12 animate-spin rounded-full border-[3px] border-red-500/20 border-t-red-500"
      />
      <span className="text-sm font-medium text-white/70">
        {showRetry ? "Still connecting…" : "Connecting, please wait"}
      </span>
      {showRetry ? (
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          Retry now
        </Button>
      ) : null}
    </div>
  );
}

function StreamFailedPlaceholder({
  failure,
  onRetry,
}: {
  failure: StreamFailure | null;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3" role="alert">
      <VideoOff className="size-6 text-muted-foreground/40" />
      <span className="text-sm font-medium text-white/70">
        {failure === "no_relay"
          ? "Could not reach the relay server."
          : "Could not connect to this player."}
      </span>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        Reconnect
      </Button>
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
  const { stream, status, failure, markVideoFrameReady, retry } = useStreamViewer(
    licenseId,
    { playerId, playerLicense, connectionEpoch, resourceBootId },
    true
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const latestFpsRef = useRef(displayableFps(fps));
  const latestPingRef = useRef(displayablePing(ping));
  const [displayedFps, setDisplayedFps] = useState<number | null>(() => displayableFps(fps));
  const [displayedPing, setDisplayedPing] = useState(() => displayablePing(ping));
  const [renderedStream, setRenderedStream] = useState<MediaStream | null>(null);
  const streamUnavailable = status === "disconnected" || status === "error";
  const shouldMountVideo = Boolean(stream && !streamUnavailable);
  const videoHasRenderedFrame = Boolean(stream && renderedStream === stream && !streamUnavailable);
  const displayedStatus = status === "connected" && !videoHasRenderedFrame ? "connecting" : status;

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

    let cancelled = false;
    let frameCallbackId: number | null = null;
    const confirmFirstFrame = () => {
      if (cancelled || !stream || video.srcObject !== stream) return;
      setRenderedStream(stream);
      markVideoFrameReady(stream);
    };
    const confirmLoadedFrame = () => {
      if (
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        && video.videoWidth > 0
        && video.videoHeight > 0
      ) confirmFirstFrame();
    };
    video.addEventListener("loadeddata", confirmLoadedFrame);
    video.addEventListener("playing", confirmLoadedFrame);
    if (stream && typeof video.requestVideoFrameCallback === "function") {
      frameCallbackId = video.requestVideoFrameCallback(() => confirmFirstFrame());
    } else {
      confirmLoadedFrame();
    }

    return () => {
      cancelled = true;
      video.removeEventListener("loadeddata", confirmLoadedFrame);
      video.removeEventListener("playing", confirmLoadedFrame);
      if (frameCallbackId !== null && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(frameCallbackId);
      }
      video.srcObject = null;
    };
  }, [stream, markVideoFrameReady]);

  useEffect(() => {
    const metricTimer = window.setInterval(() => {
      setDisplayedFps(latestFpsRef.current);
      setDisplayedPing(latestPingRef.current);
    }, STREAM_METRIC_REFRESH_MS);

    return () => window.clearInterval(metricTimer);
  }, []);

  return (
    <Card ref={cardRef} className="p-0">
      <CardContent
        className={
          "relative flex items-center justify-center bg-black/50 p-0 " +
          (large ? "h-[70vh] min-h-80 w-full" : "aspect-video")
        }
      >
        {shouldMountVideo ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className={
              "absolute inset-0 h-full w-full object-cover "
              + (videoHasRenderedFrame ? "opacity-100" : "opacity-0")
            }
          />
        ) : null}
        {!videoHasRenderedFrame && !streamUnavailable ? (
          <StreamConnectingPlaceholder onRetry={retry} />
        ) : !videoHasRenderedFrame ? (
          <StreamFailedPlaceholder failure={failure} onRetry={retry} />
        ) : null}
        <div className="absolute left-2 top-2 z-10 flex items-center gap-2 rounded-md border border-border bg-popover/85 px-2.5 py-1 text-[11px] font-semibold tabular-nums shadow-sm backdrop-blur-md">
          <span className="text-emerald-400">FPS {displayedFps ?? "—"}</span>
          <span aria-hidden="true" className="h-3 w-px bg-border" />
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
            anchorRef={cardRef}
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
              "rounded-md bg-popover/85 backdrop-blur-md " +
              (displayedStatus === "connected" ? "border-primary/50 text-primary" : "border-muted-foreground/30 text-muted-foreground")
            }
          >
            {displayedStatus === "connected" ? "● LIVE" : displayedStatus === "connecting" ? "Connecting…" : displayedStatus === "error" ? "Error" : "Disconnected"}
          </Badge>
        </div>
        <span className="absolute bottom-2 left-2 z-10 max-w-[calc(100%_-_7rem)] truncate rounded-md border border-border bg-popover/85 px-2.5 py-1 text-[11px] font-medium shadow-sm backdrop-blur-md">
          {playerName}
        </span>
      </CardContent>
    </Card>
  );
}
