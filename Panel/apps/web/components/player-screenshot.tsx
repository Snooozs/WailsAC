"use client";

import { Camera, CameraOff } from "lucide-react";
import { useEffect, useState } from "react";

import { useNow } from "@/hooks/use-now";
import { screenshotImageUrl } from "@/lib/api/client";
import { SCREENSHOT_INTERVAL_MS, SCREENSHOT_MAX_AGE_MS, screenshotKey, type LivePlayerState, type ScreenshotStamp } from "@/lib/types";
import { cn } from "@/lib/utils";

/** The screenshot of this connection, if one has arrived. The epoch and boot id make it exact: a
 *  FiveM source id that was reused by someone else never matches the previous player's picture. */
export function stampFor(stamps: ScreenshotStamp[] | undefined, player: Pick<LivePlayerState, "id" | "connectionEpoch" | "resourceBootId">): ScreenshotStamp | undefined {
  if (!stamps) return undefined;
  const key = screenshotKey({ serverId: player.id, connectionEpoch: player.connectionEpoch, resourceBootId: player.resourceBootId });
  return stamps.find((stamp) => screenshotKey(stamp) === key);
}

/** Loads the next picture off screen and swaps it in once it is ready, so a new screenshot never
 *  flashes the card empty in between. */
function useLoadedUrl(url: string | null): { url: string | null; failed: boolean } {
  const [state, setState] = useState<{ url: string | null; failed: boolean }>({ url: null, failed: false });
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.onload = () => {
      if (!cancelled) setState({ url, failed: false });
    };
    image.onerror = () => {
      if (!cancelled) setState((previous) => ({ url: previous.url, failed: previous.url === null }));
    };
    image.src = url;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [url]);
  return state;
}

export function PlayerScreenshot({
  licenseId,
  stamp,
  supported,
  className,
}: {
  licenseId: string;
  stamp: ScreenshotStamp | undefined;
  /** False when the resource of this server is too old to send screenshots. */
  supported: boolean;
  className?: string;
}) {
  const now = useNow(1000);
  const url = stamp ? screenshotImageUrl(licenseId, stamp) : null;
  const loaded = useLoadedUrl(url);
  const age = stamp ? Math.max(0, now - stamp.at) : null;
  const expired = age !== null && age > SCREENSHOT_MAX_AGE_MS;
  const stale = age !== null && age > SCREENSHOT_INTERVAL_MS * 2.5;

  if (!stamp || expired || (!loaded.url && loaded.failed)) {
    return (
      <div className={cn("flex size-full flex-col items-center justify-center gap-1.5 text-center text-white/45", className)}>
        {supported ? <Camera className="size-6" strokeWidth={1.5} /> : <CameraOff className="size-6" strokeWidth={1.5} />}
        <span className="px-3 text-[11px] leading-tight">{supported ? "Waiting for the next screenshot" : "Screenshots need a newer Wails version"}</span>
      </div>
    );
  }

  return (
    <div className={cn("relative size-full", className)}>
      {loaded.url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={loaded.url} alt="" className="size-full object-cover" referrerPolicy="no-referrer" draggable={false} />
      ) : (
        <div className="size-full animate-pulse bg-white/5" />
      )}
      {age !== null && (
        <span
          className={cn(
            "absolute bottom-2 right-2 rounded-md border border-white/10 bg-black/60 px-1.5 py-0.5 text-[10px] font-medium tabular-nums backdrop-blur-sm",
            stale ? "text-amber-300" : "text-white/75"
          )}
        >
          {Math.round(age / 1000)} s ago
        </span>
      )}
    </div>
  );
}
