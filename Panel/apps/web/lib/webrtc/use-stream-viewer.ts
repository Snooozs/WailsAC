"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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

const WEBRTC_DISCONNECT_GRACE_MS = 8_000;
const WEBRTC_CONNECT_TIMEOUT_MS = 12_000;
const WEBRTC_TRANSPORT_CONNECT_TIMEOUT_MS = 4_000;
const MAX_AUTOMATIC_RETRIES = 2;
const MAX_PENDING_ICE_CANDIDATES = 64;

// Unchecking a player unmounts its viewer. The stop request used to be fire-and-forget, so a fast
// re-check could start the replacement while the previous NUI peer was still closing. Keep the
// small, target-bound promise outside the component so the replacement mount waits for it.
const pendingStops = new Map<string, Promise<void>>();

function trackPendingStop(connectionKey: string, operation: Promise<unknown>): Promise<void> {
  const tracked = operation.catch(() => undefined).then(() => undefined).finally(() => {
    if (pendingStops.get(connectionKey) === tracked) pendingStops.delete(connectionKey);
  });
  pendingStops.set(connectionKey, tracked);
  return tracked;
}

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
  const receivedStreamRef = useRef<MediaStream | null>(null);
  const renderedStreamRef = useRef<MediaStream | null>(null);
  const confirmConnectedRef = useRef<() => void>(() => {});
  const automaticRetriesRef = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const markVideoFrameReady = useCallback((renderedStream: MediaStream) => {
    if (receivedStreamRef.current !== renderedStream) return;
    renderedStreamRef.current = renderedStream;
    confirmConnectedRef.current();
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let retryRequested = false;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let transportTimer: ReturnType<typeof setTimeout> | null = null;
    let offerPublished = false;
    let receivedStream: MediaStream | null = null;
    let requestedStreamId: string | null = null;
    let settleStartup!: () => void;
    let startupSettled = false;
    const startupBarrier = new Promise<void>((resolve) => {
      settleStartup = () => {
        if (startupSettled) return;
        startupSettled = true;
        resolve();
      };
    });
    const pendingLocalCandidates: RTCIceCandidateInit[] = [];
    const remoteCandidates = new RemoteIceCandidateQueue();
    const setCurrentStatus = (nextStatus: StreamStatus) => {
      setStatusState({ key: connectionKey, status: nextStatus });
    };
    const setCurrentStream = (nextStream: MediaStream | null) => {
      setStreamState({ key: connectionKey, stream: nextStream });
    };
    const clearConnectionTimers = () => {
      if (disconnectTimer !== null) clearTimeout(disconnectTimer);
      if (connectTimer !== null) clearTimeout(connectTimer);
      if (transportTimer !== null) clearTimeout(transportTimer);
      disconnectTimer = null;
      connectTimer = null;
      transportTimer = null;
    };
    const confirmConnected = () => {
      const pc = pcRef.current;
      if (cancelled || !pc || pc.connectionState !== "connected") return;
      // Hidden heartbeat probes deliberately have no <video>; their transport-level connection is
      // the proof. A visible Multistream card is only live after its exact MediaStream has produced
      // a decoded browser frame. Merely receiving ontrack can still mean a black/no-frame source.
      if (
        !preauthorizedStream
        && (!receivedStream || renderedStreamRef.current !== receivedStream)
      ) return;
      clearConnectionTimers();
      automaticRetriesRef.current = 0;
      setCurrentStatus("connected");
    };
    confirmConnectedRef.current = confirmConnected;
    const retryOrFail = (reason: string) => {
      if (cancelled || retryRequested) return;
      if (preauthorizedStream || automaticRetriesRef.current >= MAX_AUTOMATIC_RETRIES) {
        console.warn("[Wails/stream-viewer] Stream negotiation failed:", reason);
        setCurrentStatus("error");
        return;
      }
      retryRequested = true;
      automaticRetriesRef.current += 1;
      setCurrentStatus("connecting");
      setAttempt((current) => current + 1);
    };
    const updateTransportTimer = (pc: RTCPeerConnection) => {
      if (cancelled || preauthorizedStream || pcRef.current !== pc) return;
      const awaitingTransport = () => pc.connectionState === "connecting"
        && (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed");
      if (!awaitingTransport()) {
        if (transportTimer !== null) clearTimeout(transportTimer);
        transportTimer = null;
        return;
      }
      if (transportTimer !== null) return;
      // ICE can succeed while the subsequent transport handshake stalls on a reconnect. A fresh
      // peer can recover that state without spending the full first-video deadline on each retry.
      transportTimer = setTimeout(() => {
        transportTimer = null;
        if (!cancelled && pcRef.current === pc && awaitingTransport()) {
          retryOrFail("transport_connection_timeout");
        }
      }, WEBRTC_TRANSPORT_CONNECT_TIMEOUT_MS);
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
        .catch((err) => {
          console.error("[Wails/stream-viewer] Failed to accept remote answer:", err);
          if (!cancelled && pcRef.current === pc) retryOrFail("remote_answer_failed");
        });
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
      retryOrFail("remote_stream_stopped");
    }

    function onStreamError(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail.data.streamId !== streamIdRef.current) return;
      console.warn("[Wails/stream-viewer] FiveM stream failed:", detail.data.error);
      retryOrFail("remote_stream_error");
    }

    webrtcEvents.addEventListener("webrtc:answer", onAnswer);
    webrtcEvents.addEventListener("webrtc:ice_candidate", onIceCandidate);
    webrtcEvents.addEventListener("webrtc:stream_stopped", onStreamStopped);
    webrtcEvents.addEventListener("webrtc:stream_error", onStreamError);

    async function start() {
      try {
        const previousStop = pendingStops.get(connectionKey);
        if (previousStop) await previousStop;
        if (cancelled) {
          settleStartup();
          return;
        }
        await waitForLiveChannelConnected(licenseId, abortController.signal);
        if (cancelled) {
          settleStartup();
          return;
        }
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
        requestedStreamId = streamId;
        settleStartup();
        if (cancelled) return;
        streamIdRef.current = streamId;
        log("requested stream", streamId, "iceServers:", iceServers);

        connectTimer = setTimeout(() => {
          if (!cancelled && streamIdRef.current === streamId) {
            retryOrFail("connection_timeout");
          }
        }, WEBRTC_CONNECT_TIMEOUT_MS);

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
          if (!cancelled && pcRef.current === pc) {
            receivedStream = event.streams[0] ?? new MediaStream([event.track]);
            receivedStreamRef.current = receivedStream;
            renderedStreamRef.current = null;
            setCurrentStream(receivedStream);
          }
        };
        pc.oniceconnectionstatechange = () => {
          log("ICE connection state ->", pc.iceConnectionState);
          updateTransportTimer(pc);
        };
        pc.onsignalingstatechange = () => log("signaling state ->", pc.signalingState);
        pc.onconnectionstatechange = () => {
          log("connection state ->", pc.connectionState);
          if (cancelled) return;
          updateTransportTimer(pc);
          if (pc.connectionState === "connected") {
            confirmConnected();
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
            clearConnectionTimers();
            retryOrFail(`connection_${pc.connectionState}`);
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
        if (cancelled || pcRef.current !== pc || streamIdRef.current !== streamId) return;
        log("local description (offer) set, sending to FiveM");
        const localDescription = pc.localDescription ?? offer;
        await api.sendStreamOffer(licenseId, streamId, {
          type: "offer",
          sdp: localDescription.sdp!,
        });
        if (cancelled || pcRef.current !== pc || streamIdRef.current !== streamId) return;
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
        settleStartup();
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) return;
        console.error("[Wails/stream-viewer] Failed to start stream:", err);
        retryOrFail("start_failed");
      }
    }

    const abortController = new AbortController();
    start();

    return () => {
      cancelled = true;
      abortController.abort();
      clearConnectionTimers();
      remoteCandidates.clear();
      pendingLocalCandidates.length = 0;
      webrtcEvents.removeEventListener("webrtc:answer", onAnswer);
      webrtcEvents.removeEventListener("webrtc:ice_candidate", onIceCandidate);
      webrtcEvents.removeEventListener("webrtc:stream_stopped", onStreamStopped);
      webrtcEvents.removeEventListener("webrtc:stream_error", onStreamError);

      const streamAtCleanup = streamIdRef.current;
      trackPendingStop(connectionKey, startupBarrier.then(() => {
        const streamId = requestedStreamId ?? streamAtCleanup;
        return streamId ? api.stopStream(licenseId, streamId) : undefined;
      }));
      receivedStream?.getTracks().forEach((track) => track.stop());
      pcRef.current?.getReceivers().forEach((receiver) => receiver.track?.stop());
      pcRef.current?.close();
      pcRef.current = null;
      streamIdRef.current = null;
      if (receivedStreamRef.current === receivedStream) receivedStreamRef.current = null;
      if (renderedStreamRef.current === receivedStream) renderedStreamRef.current = null;
      if (confirmConnectedRef.current === confirmConnected) {
        confirmConnectedRef.current = () => {};
      }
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
    attempt,
  ]);

  return { stream, status, markVideoFrameReady };
}
