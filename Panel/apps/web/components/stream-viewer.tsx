"use client";

import { useEffect, useRef, useState } from "react";
import { VideoOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useStreamViewer } from "@/lib/webrtc/use-stream-viewer";

const STREAM_METRIC_REFRESH_MS = 3_000;

type LegacyVideoMetrics = HTMLVideoElement & {
  webkitDecodedFrameCount?: number;
};

function decodedFrameCount(video: HTMLVideoElement): number | null {
  if (typeof video.getVideoPlaybackQuality === "function") {
    const total = video.getVideoPlaybackQuality().totalVideoFrames;
    if (Number.isFinite(total) && total >= 0) return total;
  }

  const legacyTotal = (video as LegacyVideoMetrics).webkitDecodedFrameCount;
  return typeof legacyTotal === "number" && Number.isFinite(legacyTotal) && legacyTotal >= 0
    ? legacyTotal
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
  ping,
  large = false,
}: {
  licenseId: string;
  playerId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  playerName: string;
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
  const latestPingRef = useRef(displayablePing(ping));
  const [displayedPing, setDisplayedPing] = useState(() => displayablePing(ping));
  const [displayedFps, setDisplayedFps] = useState(0);
  const shouldShowVideo = Boolean(stream && status !== "disconnected" && status !== "error");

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
    const video = videoRef.current;
    let previousFrames = video ? decodedFrameCount(video) : null;
    let previousSampleAt = Date.now();

    setDisplayedPing(latestPingRef.current);
    setDisplayedFps(0);

    const metricTimer = window.setInterval(() => {
      setDisplayedPing(latestPingRef.current);

      const currentVideo = videoRef.current;
      const sampledAt = Date.now();
      const currentFrames = currentVideo && shouldShowVideo ? decodedFrameCount(currentVideo) : null;
      if (currentFrames === null || previousFrames === null || currentFrames < previousFrames) {
        setDisplayedFps(0);
      } else {
        const elapsedMs = Math.max(1, sampledAt - previousSampleAt);
        setDisplayedFps(Math.max(0, Math.round(((currentFrames - previousFrames) * 1_000) / elapsedMs)));
      }

      previousFrames = currentFrames;
      previousSampleAt = sampledAt;
    }, STREAM_METRIC_REFRESH_MS);

    return () => window.clearInterval(metricTimer);
  }, [shouldShowVideo, stream]);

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
        ) : (
          <VideoOff className="size-6 text-muted-foreground/40" />
        )}
        <div className="absolute left-2 top-2 z-10 flex items-center gap-2 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] font-semibold tabular-nums shadow-sm backdrop-blur-sm">
          <span className="text-emerald-400">FPS {displayedFps}</span>
          <span aria-hidden="true" className="h-3 w-px bg-white/15" />
          <span className="text-orange-400">Ping {displayedPing} ms</span>
        </div>
        <Badge
          variant="outline"
          className={
            "absolute right-2 top-2 rounded-none " +
            (status === "connected" ? "border-primary/50 text-primary" : "border-muted-foreground/30 text-muted-foreground")
          }
        >
          {status === "connected" ? "● LIVE" : status === "connecting" ? "Connecting…" : status === "error" ? "Error" : "Disconnected"}
        </Badge>
        <span className="absolute bottom-2 left-2 text-xs font-medium">{playerName}</span>
      </CardContent>
    </Card>
  );
}
