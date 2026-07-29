"use client";

import { useEffect, useRef, useState } from "react";
import * as api from "@/lib/api/client";
import { webrtcEvents } from "@/lib/use-live-channel";
import { useStreamViewer } from "@/lib/webrtc/use-stream-viewer";

type Probe = api.StreamRequest & {
  playerId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  probeId: string;
};

const PROBE_VIEWER_LIFETIME_MS = 17_000;
const MAX_CONCURRENT_PROBES = 4;

function ProbeConnection({ licenseId, probe, onFinished }: { licenseId: string; probe: Probe; onFinished: () => void }) {
  // This deliberately has no <video>. It is a real Panel browser peer, but the purpose is only to
  // verify the connection's existence after a missing heartbeat, not to pop an unexpected camera
  // into whatever staff page happens to be open.
  useStreamViewer(
    licenseId,
    {
      playerId: probe.playerId,
      playerLicense: probe.playerLicense,
      connectionEpoch: probe.connectionEpoch,
      resourceBootId: probe.resourceBootId,
    },
    true,
    probe
  );

  useEffect(() => {
    const timer = window.setTimeout(onFinished, PROBE_VIEWER_LIFETIME_MS);
    return () => window.clearTimeout(timer);
  }, [onFinished]);

  return null;
}

/**
 * Lives once in every server-dashboard layout. The ingress request is broadcast to active staff
 * browser sessions; the API route atomically lets one of them claim and negotiate the probe. If
 * nobody has the panel open, nothing is claimed and the FXServer performs its normal kick-only
 * timeout path. This component itself never decides whether a player is banned.
 */
export function HeartbeatLivenessProbe({ licenseId }: { licenseId: string }) {
  const [probes, setProbes] = useState<Probe[]>([]);
  const seenProbeIds = useRef(new Set<string>());
  const activeProbeIds = useRef(new Set<string>());

  useEffect(() => {
    const onProbeRequest = (event: Event) => {
      const detail = (event as CustomEvent).detail as { data?: unknown };
      const data = detail?.data;
      if (!data || typeof data !== "object") return;
      const { playerId, playerLicense, connectionEpoch, resourceBootId, probeId } = data as {
        playerId?: unknown;
        playerLicense?: unknown;
        connectionEpoch?: unknown;
        resourceBootId?: unknown;
        probeId?: unknown;
      };
      if (
        typeof playerId !== "number" ||
        !Number.isInteger(playerId) ||
        typeof playerLicense !== "string" ||
        playerLicense.length < 1 ||
        playerLicense.length > 256 ||
        typeof connectionEpoch !== "number" ||
        !Number.isSafeInteger(connectionEpoch) ||
        connectionEpoch < 1 ||
        typeof resourceBootId !== "string" ||
        !/^[a-f0-9]{64}$/.test(resourceBootId) ||
        typeof probeId !== "string" ||
        probeId.length < 12 ||
        probeId.length > 128
      )
        return;
      if (seenProbeIds.current.has(probeId)) return;
      seenProbeIds.current.add(probeId);
      // A malicious or badly stalled server must not make one open dashboard tab negotiate an
      // unbounded wall of hidden streams. Unclaimed excess probes simply expire kick-only in
      // FXServer; they never become bans.
      if (activeProbeIds.current.size >= MAX_CONCURRENT_PROBES) return;
      activeProbeIds.current.add(probeId);

      api
        .claimHeartbeatLivenessProbe(
          licenseId,
          { playerId, playerLicense, connectionEpoch, resourceBootId },
          probeId
        )
        .then((stream) => setProbes((current) => [
          ...current,
          { ...stream, playerId, playerLicense, connectionEpoch, resourceBootId, probeId },
        ]))
        // A 409 simply means another authorized tab won the race. Any other failure should leave
        // the FXServer to expire this probe as a kick, not retry indefinitely or fabricate proof.
        .catch(() => activeProbeIds.current.delete(probeId));
    };

    webrtcEvents.addEventListener("webrtc:heartbeat_liveness_probe_request", onProbeRequest);
    return () => webrtcEvents.removeEventListener("webrtc:heartbeat_liveness_probe_request", onProbeRequest);
  }, [licenseId]);

  return probes.map((probe) => (
    <ProbeConnection
      key={probe.probeId}
      licenseId={licenseId}
      probe={probe}
      onFinished={() => {
        activeProbeIds.current.delete(probe.probeId);
        setProbes((current) => current.filter((item) => item.probeId !== probe.probeId));
      }}
    />
  ));
}
