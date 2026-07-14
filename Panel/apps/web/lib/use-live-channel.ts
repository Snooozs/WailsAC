"use client";

import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Ban, LivePlayerState, ServerLog } from "@/lib/types";

const WS_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/^http/, "ws");

type WebrtcSignalEvent =
  | { type: "webrtc:answer"; streamId: string; answer: RTCSessionDescriptionInit }
  | { type: "webrtc:ice_candidate"; streamId: string; candidate: RTCIceCandidateInit }
  | { type: "webrtc:stream_started"; streamId: string }
  | { type: "webrtc:stream_stopped"; streamId: string; reason?: string };

type LiveEvent =
  | { type: "ban:created"; ban: Ban }
  | { type: "ban:deleted"; banId: string }
  | { type: "log:created"; log: ServerLog }
  | { type: "players:live"; players: LivePlayerState[] }
  | WebrtcSignalEvent;

/**
 * WebRTC signaling events (FiveM -> browser leg) aren't cacheable "data", they're transient
 * per-stream messages a specific <StreamViewer>'s peer connection needs to react to — dispatched
 * here as CustomEvents instead of TanStack Query cache writes. Consumers filter by streamId.
 */
export const webrtcEvents = new EventTarget();

/**
 * Subscribes to the per-license WebSocket channel and reconciles the live event straight into
 * the TanStack Query cache, so pages using useBans/useLogs update immediately without polling.
 */
export function useLiveChannel(licenseId: string | undefined) {
  const queryClient = useQueryClient();
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!licenseId) return;

    const ws = new WebSocket(`${WS_URL}/ws?licenseId=${licenseId}`);
    socketRef.current = ws;

    ws.onmessage = (event) => {
      let data: LiveEvent;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      if (data.type === "ban:created") {
        queryClient.setQueryData<Ban[]>(["bans", licenseId], (prev) =>
          prev ? [data.ban, ...prev] : [data.ban]
        );
        queryClient.invalidateQueries({ queryKey: ["players", licenseId] });
      }

      if (data.type === "ban:deleted") {
        queryClient.setQueryData<Ban[]>(["bans", licenseId], (prev) =>
          prev ? prev.filter((b) => b.id !== data.banId) : prev
        );
      }

      if (data.type === "players:live") {
        // Full snapshot replace, not an append — every tick from the FiveM server carries the
        // complete currently-connected roster (see handlePlayerState in apps/ingress-api).
        queryClient.setQueryData<LivePlayerState[]>(["live-players", licenseId], data.players);
      }

      if (data.type.startsWith("webrtc:")) {
        webrtcEvents.dispatchEvent(new CustomEvent(data.type, { detail: data }));
      }

      if (data.type === "log:created") {
        // useLogs() keys as ["logs", licenseId, severity | "all"] — update every cached variant
        // whose severity filter still matches this log (or is unfiltered).
        const matches = queryClient.getQueriesData<ServerLog[]>({ queryKey: ["logs", licenseId] });
        for (const [queryKey, prev] of matches) {
          if (!prev) continue;
          const severityFilter = queryKey[2];
          if (severityFilter !== "all" && severityFilter !== data.log.severity) continue;
          queryClient.setQueryData<ServerLog[]>(queryKey, [data.log, ...prev].slice(0, 200));
        }
      }
    };

    return () => {
      ws.close();
      socketRef.current = null;
    };
  }, [licenseId, queryClient]);
}
