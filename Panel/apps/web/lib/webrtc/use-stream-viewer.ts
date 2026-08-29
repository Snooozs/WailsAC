"use client";

import { useEffect, useRef, useState } from "react";
import * as api from "@/lib/api/client";
import { webrtcEvents } from "@/lib/use-live-channel";

export type StreamStatus = "connecting" | "connected" | "disconnected" | "error";
type PreauthorizedStream = {
  streamId: string;
  iceServers: RTCIceServer[];
};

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

const WEBRTC_DISCONNECT_GRACE_MS = 8_000;
const MAX_PENDING_ICE_CANDIDATES = 64;

/** Trickle ICE is delivered independently from the SDP answer. Browsers reject addIceCandidate
 * before setRemoteDescription, so retain a small bounded queue and flush it in arrival order once
 * the answer is installed. */
export class RemoteIceCandidateQueue {
  private pending: RTCIceCandidateInit[] = [];
  private ready = false;
  private operation: Promise<void> = Promise.resolve();

  enqueue(
    candidate: RTCIceCandidateInit,
    addCandidate: (candidate: RTCIceCandidateInit) => Promise<void>
  ): Promise<void> {
    if (!this.ready) {
      if (this.pending.length >= MAX_PENDING_ICE_CANDIDATES) this.pending.shift();
      this.pending.push(candidate);
      return Promise.resolve();
    }
    return this.schedule(candidate, addCandidate);
  }

  markRemoteDescriptionReady(
    addCandidate: (candidate: RTCIceCandidateInit) => Promise<void>
  ): Promise<void> {
    if (this.ready) return this.operation;
    this.ready = true;
    const queued = this.pending.splice(0);
    for (const candidate of queued) this.schedule(candidate, addCandidate);
    return this.operation;
  }

  clear() {
    this.pending = [];
    this.ready = false;
    this.operation = Promise.resolve();
  }

  private schedule(
    candidate: RTCIceCandidateInit,
    addCandidate: (candidate: RTCIceCandidateInit) => Promise<void>
  ): Promise<void> {
    const next = this.operation.catch(() => undefined).then(() => addCandidate(candidate));
    this.operation = next;
    return next;
  }
}

function log(...args: unknown[]) {
  console.log("[Wails/stream-viewer]", ...args);
}

/**
 * Requests a live spectate stream for one player and negotiates the browser side of the
 * RTCPeerConnection. See Wails/web/ui.js for the FiveM-side answerer and
 * apps/server/src/routes/webrtc.ts for the signaling relay this talks to.
 */
export function useStreamViewer(
  licenseId: string,
  target: api.StreamPlayerTarget,
  enabled: boolean,
  preauthorizedStream?: PreauthorizedStream
) {
  const { playerId, playerLicense, connectionEpoch, resourceBootId } = target;
  const connectionKey = enabled
    ? `${licenseId}:${playerId}:${playerLicense}:${connectionEpoch}:${resourceBootId}`
    : "disabled";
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
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let offerPublished = false;
    const pendingLocalCandidates: RTCIceCandidateInit[] = [];
    const remoteCandidates = new RemoteIceCandidateQueue();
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
      const pc = pcRef.current;
      pc
        .setRemoteDescription(detail.data.answer as RTCSessionDescriptionInit)
        .then(async () => {
          if (cancelled || pcRef.current !== pc) return;
          log("remote description (answer) set");
          await remoteCandidates.markRemoteDescriptionReady(async (candidate) => {
            try {
              await pc.addIceCandidate(candidate);
            } catch (err) {
              console.warn("[Wails/stream-viewer] Failed to add queued ICE candidate:", err);
            }
          });
        })
        .catch((err) => console.error("[Wails/stream-viewer] Failed to accept remote answer:", err));
    }

    function onIceCandidate(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current || !pcRef.current) return;
      log("received remote ICE candidate");
      const pc = pcRef.current;
      remoteCandidates
        .enqueue(detail.data.candidate as RTCIceCandidateInit, async (candidate) => {
          try {
            await pc.addIceCandidate(candidate);
          } catch (err) {
            console.warn("[Wails/stream-viewer] Failed to add ICE candidate:", err);
          }
        })
        .catch((err) => console.warn("[Wails/stream-viewer] Failed to add ICE candidate:", err));
    }

    function onStreamStopped(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current) return;
      log("stream stopped, reason:", detail.data.reason);
      setCurrentStatus("disconnected");
    }

    webrtcEvents.addEventListener("webrtc:answer", onAnswer);
    webrtcEvents.addEventListener("webrtc:ice_candidate", onIceCandidate);
    webrtcEvents.addEventListener("webrtc:stream_stopped", onStreamStopped);

    async function start() {
      try {
        // Normal multistream cards request their own stream. The heartbeat-recovery component has
        // already atomically claimed a server-issued probe, so it must use exactly that stream id
        // rather than issuing a second unrelated request.
        const { streamId, iceServers } = preauthorizedStream
          ?? (await api.requestStream(licenseId, {
            playerId,
            playerLicense,
            connectionEpoch,
            resourceBootId,
          }));
        if (cancelled) {
          api.stopStream(licenseId, streamId).catch(() => {});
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
          if (pc.connectionState === "connected") {
            if (disconnectTimer !== null) clearTimeout(disconnectTimer);
            disconnectTimer = null;
            setCurrentStatus("connected");
          } else if (pc.connectionState === "disconnected") {
            // WebRTC commonly reports a transient disconnect while ICE changes route. Do not tear
            // down a healthy stream unless it stays disconnected beyond the recovery window.
            setCurrentStatus("connecting");
            if (disconnectTimer === null) {
              disconnectTimer = setTimeout(() => {
                disconnectTimer = null;
                if (!cancelled && pcRef.current === pc && pc.connectionState === "disconnected") {
                  setCurrentStatus("disconnected");
                }
              }, WEBRTC_DISCONNECT_GRACE_MS);
            }
          } else if (["failed", "closed"].includes(pc.connectionState)) {
            if (disconnectTimer !== null) clearTimeout(disconnectTimer);
            disconnectTimer = null;
            setCurrentStatus("disconnected");
          }
        };
        pc.onicecandidate = (event) => {
          if (event.candidate) {
            log("local ICE candidate:", event.candidate.candidate);
            const candidate = event.candidate.toJSON();
            if (!offerPublished) {
              if (pendingLocalCandidates.length >= MAX_PENDING_ICE_CANDIDATES) {
                pendingLocalCandidates.shift();
              }
              pendingLocalCandidates.push(candidate);
            } else {
              api.sendStreamIceCandidate(licenseId, streamId, candidate).catch((err) =>
                console.warn("[Wails/stream-viewer] Failed to send ICE candidate:", err)
              );
            }
          } else {
            log("local ICE gathering complete");
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        log("local description (offer) set, sending to FiveM");
        await api.sendStreamOffer(licenseId, streamId, { type: offer.type, sdp: offer.sdp! });
        offerPublished = true;
        for (const candidate of pendingLocalCandidates.splice(0)) {
          if (cancelled) break;
          try {
            await api.sendStreamIceCandidate(licenseId, streamId, candidate);
          } catch (err) {
            console.warn("[Wails/stream-viewer] Failed to send queued ICE candidate:", err);
          }
        }
      } catch (err) {
        console.error("[Wails/stream-viewer] Failed to start stream:", err);
        if (!cancelled) setCurrentStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      if (disconnectTimer !== null) clearTimeout(disconnectTimer);
      disconnectTimer = null;
      remoteCandidates.clear();
      pendingLocalCandidates.length = 0;
      webrtcEvents.removeEventListener("webrtc:answer", onAnswer);
      webrtcEvents.removeEventListener("webrtc:ice_candidate", onIceCandidate);
      webrtcEvents.removeEventListener("webrtc:stream_stopped", onStreamStopped);

      if (streamIdRef.current) {
        api.stopStream(licenseId, streamIdRef.current).catch(() => {});
      }
      pcRef.current?.close();
      pcRef.current = null;
      streamIdRef.current = null;
      setCurrentStream(null);
    };
  }, [
    licenseId,
    playerId,
    playerLicense,
    connectionEpoch,
    resourceBootId,
    enabled,
    connectionKey,
    preauthorizedStream,
  ]);

  return { stream, status };
}
