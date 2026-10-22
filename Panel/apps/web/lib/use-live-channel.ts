"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { screenshotKey, type Ban, type LicenseEvent, type LivePlayerState, type NativeWatchChange, type ScreenshotStamp, type ServerLog } from "@/lib/types";

const WS_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/^http/, "ws");

// Not in @wails/types's LicenseEvent union yet (see handleHealthReport in
// apps/ingress-api/src/handlers.ts, which publishes exactly this envelope) — typed locally here
// the same way the other events are, rather than editing the shared package for this feature.
type ServerHealthEvent = {
  type: "server:health";
  data: { version: string; checks: Record<string, boolean>; reportedAt: string };
};

// Same situation as ServerHealthEvent above: `NativeWatchChange` itself is shared (@wails/types,
// used by apps/ingress-api's handleNativeWatch), but the envelope's `type` string isn't yet added
// to the LicenseEvent union — typed locally here rather than editing the shared package.
export type NativeWatchEntry = NativeWatchChange & { reportedAt: string; serverId: number };
type NativeWatchEvent = {
  type: "player:nativeWatch";
  data: {
    serverId: number;
    changes: NativeWatchChange[];
    reportedAt: string;
    snapshot?: boolean;
    snapshotStart?: boolean;
  };
};

// The ingress publishes this when a player's screenshot has been stored: only the stamp travels, the
// picture itself is fetched as an image (see screenshotImageUrl).
type ScreenshotEvent = { type: "player:screenshot"; data: { stamp: ScreenshotStamp } };

// Every message on this channel is the same unified envelope `{ type, data }` (see
// publishLicenseEvent in apps/ingress-api/src/realtime.ts and apps/server/src/realtime/hub.ts):
// `type` is a trusted routing string the publisher chose explicitly, `data` is the payload —
// there is no way for a caller (or, for the webrtc case, a client-controlled field) to spread
// itself into the top level and forge routing. All payload reads below therefore go through
// `.data.*`, never the top level.

/**
 * WebRTC signaling events (FiveM -> browser leg) aren't cacheable "data", they're transient
 * per-stream messages a specific <StreamViewer>'s peer connection needs to react to — dispatched
 * here as CustomEvents instead of TanStack Query cache writes. Consumers filter by streamId.
 */
export const webrtcEvents = new EventTarget();

const liveChannelStatus = new Map<string, boolean>();
const liveChannelListeners = new Map<string, Set<() => void>>();

function setLiveChannelConnected(licenseId: string, connected: boolean) {
  const current = liveChannelStatus.get(licenseId) === true;
  if (current === connected) return;
  if (connected) liveChannelStatus.set(licenseId, true);
  else liveChannelStatus.delete(licenseId);
  for (const listener of liveChannelListeners.get(licenseId) ?? []) listener();
}

/** WebRTC answers and ICE candidates return through this authenticated socket. Starting a new
 * negotiation while it is between reconnect attempts loses transient signaling events, leaving
 * the viewer stuck on "Connecting…" until the whole page is refreshed. */
export function waitForLiveChannelConnected(
  licenseId: string,
  signal?: AbortSignal,
  timeoutMs = 5_000
): Promise<void> {
  if (liveChannelStatus.get(licenseId) === true) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const listeners = liveChannelListeners.get(licenseId) ?? new Set<() => void>();
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      listeners.delete(onStatusChange);
      if (listeners.size === 0) liveChannelListeners.delete(licenseId);
      if (error) reject(error);
      else resolve();
    };
    const onStatusChange = () => {
      if (liveChannelStatus.get(licenseId) === true) finish();
    };
    const onAbort = () => finish(new DOMException("Aborted", "AbortError"));
    const timer = window.setTimeout(
      () => finish(new Error("live_channel_connection_timeout")),
      timeoutMs
    );

    listeners.add(onStatusChange);
    liveChannelListeners.set(licenseId, listeners);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    else onStatusChange();
  });
}

export function useLiveChannelConnected(licenseId: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const listeners = liveChannelListeners.get(licenseId) ?? new Set<() => void>();
    listeners.add(listener);
    liveChannelListeners.set(licenseId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) liveChannelListeners.delete(licenseId);
    };
  }, [licenseId]);
  const getSnapshot = useCallback(() => liveChannelStatus.get(licenseId) === true, [licenseId]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/**
 * Subscribes to the per-license WebSocket channel and reconciles the live event straight into
 * the TanStack Query cache, so pages using useBans/useLogs update immediately without polling.
 */
export function useLiveChannel(licenseId: string | undefined) {
  const queryClient = useQueryClient();
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!licenseId) return;

    let disposed = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const reconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      const delay = Math.min(1_000 * (2 ** reconnectAttempt), 15_000);
      reconnectAttempt = Math.min(reconnectAttempt + 1, 4);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(`${WS_URL}/ws?licenseId=${licenseId}`);
      socketRef.current = ws;
      ws.onopen = () => {
        reconnectAttempt = 0;
        setLiveChannelConnected(licenseId, true);
      };
      ws.onerror = () => {
        setLiveChannelConnected(licenseId, false);
        // Browsers normally follow an error with close. Closing explicitly covers CEF variants
        // that leave an errored socket half-open and would otherwise never enter the retry path.
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close();
      };
      ws.onclose = () => {
        if (socketRef.current === ws) socketRef.current = null;
        setLiveChannelConnected(licenseId, false);
        reconnect();
      };

      ws.onmessage = (event) => {
      let data: LicenseEvent | ServerHealthEvent | NativeWatchEvent | ScreenshotEvent;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      if (data.type === "ban:created") {
        queryClient.setQueryData<Ban[]>(["bans", licenseId], (prev) =>
          prev ? [data.data.ban, ...prev] : [data.data.ban]
        );
        // Ingress can publish the freshly-created Prisma record before the customer-facing API
        // serializer has flattened playerName and normalized dates. Refresh immediately so a ban
        // opened from the live table always uses the same stable shape as a normal page load.
        queryClient.invalidateQueries({ queryKey: ["bans", licenseId] });
        queryClient.invalidateQueries({ queryKey: ["players", licenseId] });
        queryClient.invalidateQueries({ queryKey: ["license-counts", licenseId] });
      }

      if (data.type === "ban:deleted") {
        queryClient.setQueryData<Ban[]>(["bans", licenseId], (prev) =>
          prev
            ? prev.filter((b) => b.id !== data.data.banId)
            : prev
        );
        queryClient.invalidateQueries({ queryKey: ["license-counts", licenseId] });
      }

      if (data.type === "players:live") {
        // Full snapshot replace, not an append — every tick from the FiveM server carries the
        // complete currently-connected roster (see handlePlayerState in apps/ingress-api).
        queryClient.setQueryData<LivePlayerState[]>(["live-players", licenseId], data.data.players);
      }

      // Not in the LicenseEvent union (ingress-api publishes them from handlePlayerState), so compared as strings.
      if ((data.type as string) === "player:joined" || (data.type as string) === "player:left") {
        // The Globe polls too, but a join or a leave should show at once, not at the next tick.
        queryClient.invalidateQueries({ queryKey: ["globe", licenseId] });
      }

      if (data.type === "player:screenshot") {
        const stamp = data.data?.stamp;
        if (stamp && typeof stamp.serverId === "number" && typeof stamp.at === "number") {
          queryClient.setQueryData<ScreenshotStamp[]>(["screenshots", licenseId], (previous) => {
            const key = screenshotKey(stamp);
            const others = (previous ?? []).filter((entry) => screenshotKey(entry) !== key);
            return [...others, stamp];
          });
        }
      }

      if (data.type.startsWith("webrtc:")) {
        webrtcEvents.dispatchEvent(new CustomEvent(data.type, { detail: data }));
      }

      if (data.type === "server:health") {
        // onLatest/allPassed are computed server-side against the latest uploaded Version, so a
        // client-side merge here could get them wrong (e.g. right after a fresh version upload
        // this page's cache hasn't seen) — invalidate and let the health route recompute them.
        queryClient.invalidateQueries({ queryKey: ["server-health", licenseId] });
        queryClient.invalidateQueries({ queryKey: ["server-health-overview"] });
      }

      if (data.type === "player:nativeWatch") {
        // Keyed per serverId (not just per licenseId) so multiple simultaneously-watched players
        // don't mix feeds — newest first, capped so a chatty client can't grow this unbounded.
        const { serverId, changes, reportedAt } = data.data;
        const entries: NativeWatchEntry[] = changes.map((change) => ({ ...change, reportedAt, serverId }));
        queryClient.setQueryData<NativeWatchEntry[]>(["native-watch", licenseId, serverId], (prev) =>
          data.data.snapshotStart ? entries : [...entries, ...(prev ?? [])].slice(0, 200)
        );
      }

      if (data.type === "log:created") {
        // useLogs() keys as ["logs", licenseId, severity | "all"] — update every cached variant
        // whose severity filter still matches this log (or is unfiltered).
        const matches = queryClient.getQueriesData<ServerLog[]>({ queryKey: ["logs", licenseId] });
        for (const [queryKey, prev] of matches) {
          if (!prev) continue;
          const severityFilter = queryKey[2];
          if (severityFilter !== "all" && severityFilter !== data.data.log.severity) continue;
          queryClient.setQueryData<ServerLog[]>(queryKey, [data.data.log, ...prev].slice(0, 200));
        }
      }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      setLiveChannelConnected(licenseId, false);
      const ws = socketRef.current;
      socketRef.current = null;
      ws?.close();
    };
  }, [licenseId, queryClient]);
}
