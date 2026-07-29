"use client";

import { useEffect, useRef } from "react";
import { VideoOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useStreamViewer } from "@/lib/webrtc/use-stream-viewer";

export function StreamViewer({
  licenseId,
  playerId,
  playerLicense,
  connectionEpoch,
  resourceBootId,
  playerName,
  large = false,
}: {
  licenseId: string;
  playerId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  playerName: string;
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
  const shouldShowVideo = stream && status !== "disconnected" && status !== "error";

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
        <Badge
          variant="outline"
          className={
            "absolute left-2 top-2 rounded-none " +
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
