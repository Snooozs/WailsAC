"use client";

import { useEffect, useRef, useState } from "react";
import * as api from "@/lib/api/client";
import { webrtcEvents } from "@/lib/use-live-channel";

export type StreamStatus = "connecting" | "connected" | "disconnected" | "error";

// Same server list as Wails/web/ui.js's answerer side — kept in sync deliberately.
const STUN_SERVERS: RTCIceServer[] = [
  {
    urls: [
      "stun:stun1.l.google.com:19302",
      "stun:stun2.l.google.com:19302",
      "stun:stun.cloudflare.com:3478",
      "stun:openrelay.metered.ca:80",
    ],
  },
];

function log(...args: unknown[]) {
  console.log("[Wails/stream-viewer]", ...args);
}

/**
 * Requests a live spectate stream for one player and negotiates the browser side of the
 * RTCPeerConnection. See Wails/web/ui.js for the FiveM-side answerer and
 * apps/server/src/routes/webrtc.ts for the signaling relay this talks to.
 */
export function useStreamViewer(licenseId: string, playerId: number, enabled: boolean) {
  const connectionKey = enabled ? `${licenseId}:${playerId}` : "disabled";
  const [streamState, setStreamState] = useState<{ key: string; stream: MediaStream | null }>({
    key: connectionKey,
    stream: null,
  });
  const [statusState, setStatusState] = useState<{ key: string; status: StreamStatus }>({
    key: connectionKey,
    status: "connecting",
  });
  const stream = streamState.key === connectionKey ? streamState.stream : null;
  const status = statusState.key === connectionKey ? statusState.status : "connecting";
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    const setCurrentStatus = (nextStatus: StreamStatus) => {
      setStatusState({ key: connectionKey, status: nextStatus });
    };
    const setCurrentStream = (nextStream: MediaStream | null) => {
      setStreamState({ key: connectionKey, stream: nextStream });
    };

    function onAnswer(event: Event) {
      const detail = (event as CustomEvent).detail;
      log("received webrtc:answer for", detail.data.streamId, "(waiting for", streamIdRef.current, ")");
      if (detail.data.streamId !== streamIdRef.current || !pcRef.current) return;
      pcRef.current
        .setRemoteDescription(detail.data.answer as RTCSessionDescriptionInit)
        .then(() => log("remote description (answer) set"))
        .catch((err) => console.error("[Wails/stream-viewer] Failed to set remote description:", err));
    }

    function onIceCandidate(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current || !pcRef.current) return;
      log("received remote ICE candidate");
      pcRef.current
        .addIceCandidate(detail.data.candidate as RTCIceCandidateInit)
        .catch((err) => console.warn("[Wails/stream-viewer] Failed to add ICE candidate:", err));
    }

    function onStreamStopped(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current) return;
      log("stream stopped, reason:", detail.data.reason);
      setCurrentStatus("disconnected");
    }

    function onStreamError(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current) return;
      console.error("[Wails/stream-viewer] client stream error:", detail.data.error);
      setCurrentStatus("error");
    }

    webrtcEvents.addEventListener("webrtc:answer", onAnswer);
    webrtcEvents.addEventListener("webrtc:ice_candidate", onIceCandidate);
    webrtcEvents.addEventListener("webrtc:stream_stopped", onStreamStopped);
    webrtcEvents.addEventListener("webrtc:stream_error", onStreamError);

    async function start() {
      try {
        const { streamId, iceServers } = await api.requestStream(licenseId, playerId);
        if (cancelled) {
          await api.stopStream(licenseId, playerId, streamId).catch(() => {});
          return;
        }
        streamIdRef.current = streamId;
        log("requested stream", streamId, "iceServers:", iceServers);

        const pc = new RTCPeerConnection({
          iceServers: [...STUN_SERVERS, ...iceServers],
          iceTransportPolicy: "all",
          iceCandidatePoolSize: 10,
          bundlePolicy: "max-bundle",
          rtcpMuxPolicy: "require",
        });
        pcRef.current = pc;

        pc.addTransceiver("video", { direction: "recvonly" });

        pc.ontrack = (event) => {
          log("ontrack fired, streams:", event.streams.length, "track readyState:", event.track.readyState);
          if (!cancelled) setCurrentStream(event.streams[0] ?? null);
        };
        pc.oniceconnectionstatechange = () => log("ICE connection state ->", pc.iceConnectionState);
        pc.onsignalingstatechange = () => log("signaling state ->", pc.signalingState);
        pc.onconnectionstatechange = () => {
          log("connection state ->", pc.connectionState);
          if (cancelled) return;
          if (pc.connectionState === "connected") setCurrentStatus("connected");
          else if (["failed", "disconnected", "closed"].includes(pc.connectionState)) setCurrentStatus("disconnected");
        };
        pc.onicecandidate = (event) => {
          if (event.candidate) {
            log("local ICE candidate:", event.candidate.candidate);
            api.sendStreamIceCandidate(licenseId, playerId, streamId, event.candidate.toJSON()).catch((err) =>
              console.warn("[Wails/stream-viewer] Failed to send ICE candidate:", err)
            );
          } else {
            log("local ICE gathering complete");
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        log("local description (offer) set, sending to FiveM");
        await api.sendStreamOffer(licenseId, playerId, streamId, { type: offer.type, sdp: offer.sdp! });
      } catch (err) {
        console.error("[Wails/stream-viewer] Failed to start stream:", err);
        if (!cancelled) setCurrentStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      webrtcEvents.removeEventListener("webrtc:answer", onAnswer);
      webrtcEvents.removeEventListener("webrtc:ice_candidate", onIceCandidate);
      webrtcEvents.removeEventListener("webrtc:stream_stopped", onStreamStopped);
      webrtcEvents.removeEventListener("webrtc:stream_error", onStreamError);

      if (streamIdRef.current) {
        api.stopStream(licenseId, playerId, streamIdRef.current).catch(() => {});
      }
      pcRef.current?.close();
      pcRef.current = null;
      streamIdRef.current = null;
      setCurrentStream(null);
    };
  }, [licenseId, playerId, enabled, connectionKey]);

  return { stream, status };
}
