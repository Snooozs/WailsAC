"use client";

import { useEffect, useRef, useState } from "react";
import * as api from "@/lib/api/client";
import { waitForLiveChannelConnected, webrtcEvents } from "@/lib/use-live-channel";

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
    const abortController = new AbortController();
    let remoteDescriptionReady = false;
    let offerPublished = false;
    let pendingRemoteCandidates: RTCIceCandidateInit[] = [];
    let pendingLocalCandidates: RTCIceCandidateInit[] = [];
    let candidateSendChain = Promise.resolve();
    const setCurrentStatus = (nextStatus: StreamStatus) => {
      setStatusState({ key: connectionKey, status: nextStatus });
    };
    const setCurrentStream = (nextStream: MediaStream | null) => {
      setStreamState({ key: connectionKey, stream: nextStream });
    };

    const sendLocalCandidate = (streamId: string, candidate: RTCIceCandidateInit) => {
      candidateSendChain = candidateSendChain
        .then(() => {
          if (cancelled || streamIdRef.current !== streamId) return;
          return api.sendStreamIceCandidate(licenseId, streamId, candidate);
        })
        .catch((err) => console.warn("[Wails/stream-viewer] Failed to send ICE candidate:", err));
    };

    async function onAnswer(event: Event) {
      const detail = (event as CustomEvent).detail;
      log("received webrtc:answer for", detail.data.streamId, "(waiting for", streamIdRef.current, ")");
      if (detail.data.streamId !== streamIdRef.current || !pcRef.current) return;
      const pc = pcRef.current;
      try {
        await pc.setRemoteDescription(detail.data.answer as RTCSessionDescriptionInit);
        if (cancelled || pcRef.current !== pc) return;
        remoteDescriptionReady = true;
        log("remote description (answer) set");
        const queued = pendingRemoteCandidates;
        pendingRemoteCandidates = [];
        for (const candidate of queued) {
          if (cancelled || pcRef.current !== pc) return;
          try {
            await pc.addIceCandidate(candidate);
          } catch (err) {
            console.warn("[Wails/stream-viewer] Failed to add queued ICE candidate:", err);
          }
        }
      } catch (err) {
        console.error("[Wails/stream-viewer] Failed to set remote description:", err);
      }
    }

    function onIceCandidate(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current || !pcRef.current) return;
      log("received remote ICE candidate");
      const candidate = detail.data.candidate as RTCIceCandidateInit;
      if (!remoteDescriptionReady) {
        pendingRemoteCandidates.push(candidate);
        return;
      }
      pcRef.current
        .addIceCandidate(candidate)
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
      console.warn("[Wails/stream-viewer] FiveM stream failed:", detail.data.error);
      setCurrentStatus("error");
    }

    webrtcEvents.addEventListener("webrtc:answer", onAnswer);
    webrtcEvents.addEventListener("webrtc:ice_candidate", onIceCandidate);
    webrtcEvents.addEventListener("webrtc:stream_stopped", onStreamStopped);
    webrtcEvents.addEventListener("webrtc:stream_error", onStreamError);

    async function start() {
      try {
        // The FiveM answer and ICE messages are transient. Ensure their authenticated browser
        // return channel is listening before the server is asked to start the capture.
        await waitForLiveChannelConnected(licenseId, abortController.signal);
        if (cancelled) return;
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
            const candidate = event.candidate.toJSON();
            if (!offerPublished) pendingLocalCandidates.push(candidate);
            else sendLocalCandidate(streamId, candidate);
          } else {
            log("local ICE gathering complete");
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        log("local description (offer) set, sending to FiveM");
        const localDescription = pc.localDescription ?? offer;
        await api.sendStreamOffer(licenseId, streamId, {
          type: "offer",
          sdp: localDescription.sdp!,
        });
        offerPublished = true;
        const queued = pendingLocalCandidates;
        pendingLocalCandidates = [];
        for (const candidate of queued) sendLocalCandidate(streamId, candidate);
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) return;
        console.error("[Wails/stream-viewer] Failed to start stream:", err);
        if (!cancelled) setCurrentStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      abortController.abort();
      webrtcEvents.removeEventListener("webrtc:answer", onAnswer);
      webrtcEvents.removeEventListener("webrtc:ice_candidate", onIceCandidate);
      webrtcEvents.removeEventListener("webrtc:stream_stopped", onStreamStopped);
      webrtcEvents.removeEventListener("webrtc:stream_error", onStreamError);

      if (streamIdRef.current) {
        api.stopStream(licenseId, streamIdRef.current).catch(() => {});
      }
      pcRef.current?.close();
      pcRef.current = null;
      streamIdRef.current = null;
      pendingRemoteCandidates = [];
      pendingLocalCandidates = [];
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
