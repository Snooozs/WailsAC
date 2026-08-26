"use client";

import { Maximize2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const EVIDENCE_DURATION_FALLBACK_SECONDS = 5;

function finiteMediaDuration(video: HTMLVideoElement): number {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;

  if (video.seekable.length > 0) {
    const seekableEnd = video.seekable.end(video.seekable.length - 1);
    if (Number.isFinite(seekableEnd) && seekableEnd > 0) return seekableEnd;
  }

  // MediaRecorder WebM files do not always contain duration metadata. Evidence captures are
  // bounded to five seconds, so the UI can still render a correct initial timeline while CEF is
  // determining the real duration during playback.
  return EVIDENCE_DURATION_FALLBACK_SECONDS;
}

function formatPlaybackTime(value: number): string {
  const seconds = Math.max(0, Number.isFinite(value) ? Math.floor(value) : 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function EvidenceVideoPlayer({ src }: { src: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const animationFrameRef = useRef<number | null>(null);
  const hasStartedRef = useRef(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(EVIDENCE_DURATION_FALLBACK_SECONDS);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const stopProgressLoop = () => {
    if (animationFrameRef.current === null) return;
    cancelAnimationFrame(animationFrameRef.current);
    animationFrameRef.current = null;
  };

  const startProgressLoop = () => {
    stopProgressLoop();
    const tick = () => {
      const video = videoRef.current;
      if (!video || video.paused || video.ended) {
        animationFrameRef.current = null;
        return;
      }

      setCurrentTime(Number.isFinite(video.currentTime) ? video.currentTime : 0);
      const resolvedDuration = finiteMediaDuration(video);
      setDuration((previous) => previous === resolvedDuration ? previous : resolvedDuration);
      animationFrameRef.current = requestAnimationFrame(tick);
    };
    animationFrameRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => stopProgressLoop(), []);

  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) {
        video.currentTime = 0;
        setCurrentTime(0);
      }
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const progress = Math.min(1, Math.max(0, currentTime / Math.max(duration, 0.001)));

  return (
    <div ref={containerRef} className="group relative aspect-video w-full overflow-hidden border bg-black">
      <video
        ref={videoRef}
        preload="metadata"
        playsInline
        crossOrigin="use-credentials"
        className="size-full cursor-pointer object-contain"
        onClick={togglePlayback}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          setDuration(finiteMediaDuration(video));
          if (!hasStartedRef.current) {
            video.currentTime = 0;
            setCurrentTime(0);
          }
        }}
        onDurationChange={(event) => setDuration(finiteMediaDuration(event.currentTarget))}
        onPlay={() => {
          hasStartedRef.current = true;
          setIsPlaying(true);
          startProgressLoop();
        }}
        onPause={(event) => {
          stopProgressLoop();
          setIsPlaying(false);
          setCurrentTime(Number.isFinite(event.currentTarget.currentTime) ? event.currentTarget.currentTime : 0);
        }}
        onEnded={(event) => {
          stopProgressLoop();
          event.currentTarget.currentTime = 0;
          setCurrentTime(0);
          setIsPlaying(false);
        }}
        onVolumeChange={(event) => setIsMuted(event.currentTarget.muted || event.currentTarget.volume === 0)}
      >
        <source src={src} type="video/webm" />
      </video>

      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/65 to-transparent px-3 pb-2 pt-8">
        <div className="mb-2 h-1 overflow-hidden rounded-full bg-white/35" aria-hidden="true">
          <div
            data-testid="evidence-video-progress"
            className="h-full origin-left rounded-full bg-white will-change-transform"
            style={{ transform: `scaleX(${progress})` }}
          />
        </div>
        <div className="flex items-center gap-2 text-white">
          <button
            type="button"
            onClick={togglePlayback}
            className="grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            aria-label={isPlaying ? "Pause evidence video" : "Play evidence video"}
          >
            {isPlaying ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}
          </button>
          <span className="min-w-20 text-xs tabular-nums">
            {formatPlaybackTime(currentTime)} / {formatPlaybackTime(duration)}
          </span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={() => {
              const video = videoRef.current;
              if (!video) return;
              video.muted = !video.muted;
            }}
            className="grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            aria-label={isMuted ? "Unmute evidence video" : "Mute evidence video"}
          >
            {isMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
          </button>
          <button
            type="button"
            onClick={() => void containerRef.current?.requestFullscreen?.()}
            className="grid size-7 place-items-center rounded-full transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            aria-label="Show evidence video fullscreen"
          >
            <Maximize2 className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
