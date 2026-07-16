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
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    setStatus("connecting");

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
      setStatus("disconnected");
    }

    webrtcEvents.addEventListener("webrtc:answer", onAnswer);
    webrtcEvents.addEventListener("webrtc:ice_candidate", onIceCandidate);
    webrtcEvents.addEventListener("webrtc:stream_stopped", onStreamStopped);

    async function start() {
      try {
        const { streamId, iceServers } = await api.requestStream(licenseId, playerId);
        if (cancelled) return;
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
          if (!cancelled) setStream(event.streams[0] ?? null);
        };
        pc.oniceconnectionstatechange = () => log("ICE connection state ->", pc.iceConnectionState);
        pc.onsignalingstatechange = () => log("signaling state ->", pc.signalingState);
        pc.onconnectionstatechange = () => {
          log("connection state ->", pc.connectionState);
          if (cancelled) return;
          if (pc.connectionState === "connected") setStatus("connected");
          else if (["failed", "disconnected", "closed"].includes(pc.connectionState)) setStatus("disconnected");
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
        if (!cancelled) setStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      webrtcEvents.removeEventListener("webrtc:answer", onAnswer);
      webrtcEvents.removeEventListener("webrtc:ice_candidate", onIceCandidate);
      webrtcEvents.removeEventListener("webrtc:stream_stopped", onStreamStopped);

      if (streamIdRef.current) {
        api.stopStream(licenseId, playerId, streamIdRef.current).catch(() => {});
      }
      pcRef.current?.close();
      pcRef.current = null;
      streamIdRef.current = null;
      setStream(null);
    };
  }, [licenseId, playerId, enabled]);

  return { stream, status };
}
