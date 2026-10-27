import type { Server } from "node:http";
import Redis from "ioredis";
import type { RawData, WebSocketServer } from "ws";
import { db, type License } from "@wails/database";
import {
  AUTH_PROTOCOL_VERSION,
  LEGACY_UPDATE_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  type IngressSessionMode,
} from "./auth-protocol.js";
import {
  INGAME_REFRESH_PUSH_TYPE,
  INGRESS_SOCKET_OWNER_TAKEOVER_CHANNEL_PREFIX,
  ingressSocketOwnerKey,
  toLicensePolicySnapshot,
  type DownstreamDeliveryMetadata,
  type DownstreamSocketTarget,
} from "@wails/types";
import {
  decodeDownstreamMessage,
  encodeDownstreamDeliveryAck,
} from "./downstream-delivery.js";
import { sendWithCallbackTimeout } from "./bounded-ws-send.js";
import { resolveCallerIp } from "./lib/client-ip.js";
import { findLicenseByCallerIp, normalizeIp } from "./lib/license-check.js";
import { resolveCallerRateLimitKey } from "./lib/rate-limit-key.js";
import { createOwnershipTransferGuard } from "./ownership-transfer-guard.js";
import {
  loadLicensePolicySnapshot,
  revalidateLicenseSession,
} from "./policy.js";
import {
  consumeBoundedKeyedFixedWindow,
  consumeFixedWindowToken,
  createBoundedKeyedFixedWindow,
  createFixedWindowTokenBucket,
  createPendingWorkBudget,
  releasePendingWork,
  reservePendingWork,
  type FixedWindowTokenBucket,
  type PendingWorkBudget,
} from "./rate-limit.js";
import {
  redeemSessionToken,
  sessionCredentialFromUpgradeHeaders,
} from "./session-token.js";
import {
  createControlPlaneWebSocketState,
  openControlPlaneWebSocketFrame,
  sealControlPlaneWebSocketFrame,
  type ControlPlaneWebSocketState,
} from "./control-plane-crypto.js";
import {
  acquireSocketOwnership,
  enforceSocketOwnership,
  publishIfSocketOwnerCurrent,
  releaseSocketOwnership,
  renewSocketOwnership,
  SOCKET_OWNERSHIP_LEASE_TTL_MS,
  SOCKET_OWNERSHIP_RENEW_INTERVAL_MS,
  socketOwnershipMatchesTarget,
  type SocketOwnership,
} from "./socket-ownership.js";
import {
  attachRawUpgradeErrorGuard,
  claimIngressUpgrade,
  createRequestResponse,
  createIngressWebSocketServer,
  INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES,
  INGRESS_INTEGRITY_FRAME_MAX_BYTES,
  isIncomingMessageFrameSizeAllowed,
  isUpdateOnlyNotice,
  parseIncomingMessage,
  rejectIngressUpgrade,
  runUpgradeSafely,
  attachWebSocketErrorCleanup,
  attachWebSocketLiveness,
  createIncumbentProbe,
  type IncomingMessage,
} from "./ws-protocol.js";
import {
  canAcknowledgeThroughInboundFence,
  createSocketInboundFence,
  type SocketInboundFence,
} from "./ws-inbound-fence.js";
import { MESSAGE_WORK_RATE_LIMITS } from "./work-rate-limits.js";
import { describeSocketClose } from "./lib/diagnostic-log.js";
import {
  blacklistLicense,
  closeOpenPlayerSessions,
  handleBan,
  handleUnban,
  handleBlacklist,
  handleCheckSteamBan,
  handleGetBanEvidence,
  handleGetBans,
  handleGetEventRoutes,
  handleProposeEventRoutes,
  handleGetUpdate,
  handleHealthReport,
  handleHeartbeat,
  handleDevLogs,
  handleEvidenceChunk,
  handleEvidenceFinalize,
  handleEvidenceStart,
  handleEvidenceUpload,
  handleHeartbeatWebrtcProbeRequest,
  handleLogs,
  handleLookupCountry,
  handleNativeWatch,
  handlePlayers,
  handlePlayerScreenshot,
  handlePlayerState,
  handleReportIntegrity,
  handleWebrtcClientEvent,
  isTamperError,
  clearPlayerScreenshots,
  livePlayersKey,
  setGameplayProofEnabled,
  type HandlerResult,
} from "./handlers.js";
import { handleIngameQuery } from "./ingame.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
export const ingressRedis = new Redis(REDIS_URL);
export const ingressDownstreamSubscriber = new Redis(REDIS_URL);
const redis = ingressRedis;
const downstreamSubscriber = ingressDownstreamSubscriber;

const DOWNSTREAM_PREFIX = "license:";
const DOWNSTREAM_SUFFIX = ":downstream";
const MAX_PENDING_DOWNSTREAM_EVENTS = 64;
const MAX_PENDING_DOWNSTREAM_BYTES = 2 * 1024 * 1024;
const MAX_DOWNSTREAM_EVENT_BYTES = 128 * 1024;

// Per-socket message rate limit (applied in the ws.on("message") handler). Even an authenticated,
// IP-pinned licensed server must not be able to flood the ingress — a compromised one could hammer
// the DB/CPU otherwise. Generous cap: normal traffic is playerState ~every 2s + heartbeat 15s +
// health 60s + occasional ban/webrtc bursts, all well under 30/s. Excess is dropped (not
// blacklisted — dropping caps load without killing a bursty-but-legit connection).
const MSG_RATE_BURST = 300; // messages
const MSG_RATE_WINDOW_MS = 10000; // per 10s window → 30/s sustained

// Evidence chunk uploads get their OWN, separate, more generous budget — a max-size capture
// (4 MiB / 16 KiB chunks, see Wails/web/ui.js's EVIDENCE_UPLOAD_CHUNK_BYTES) is 256 evidenceChunk
// messages sent back-to-back, which would blow through the shared MSG_RATE_BURST above (and,
// while it lasted, starve heartbeat/playerState/ban traffic sharing the same socket). Reviewed
// 2026-07-17: this was previously counted against the shared bucket, silently corrupting captures
// over ~300 chunks (a dropped chunk desyncs ingress-api's sequential chunkIndex bookkeeping in
// handleEvidenceChunk). Reviewed again 2026-07-18: chunk size shrank from 18KB to 2KB (fixing
// every capture overflowing FXServer's reliable-event size and kicking the player before any
// upload happened). The current 520-message burst admits all 512 chunks plus begin/finalize and
// a small retry margin; it must stay in lockstep with server.lua's own `evidence` RATE_LIMITS entry.
const EVIDENCE_RATE_BURST = 520;
const EVIDENCE_RATE_WINDOW_MS = 10000;
const SESSION_REVALIDATE_INTERVAL_MS = 15_000;
const PREAUTH_UPGRADE_RATE_BURST = 30;
const PREAUTH_UPGRADE_RATE_WINDOW_MS = 60_000;
const PREAUTH_UPGRADE_RATE_MAX_KEYS = 10_000;
const MAX_PENDING_ROUTINE_MESSAGES = 128;
const MAX_PENDING_ROUTINE_BYTES = 2 * 1024 * 1024;
const MAX_PENDING_EVIDENCE_MESSAGES = 520;
// Four server-side captures may finish close together. Retain at most four maximum-size one-shot
// frames while the per-socket queue serializes their disk writes.
const MAX_PENDING_EVIDENCE_BYTES = 24 * 1024 * 1024;
const EVIDENCE_MESSAGE_TYPES = new Set([
  "evidenceStart",
  "evidenceChunk",
  "evidenceFinalize",
  "evidenceUpload",
]);
const _workRateLimitTypeCheck: Partial<Record<IncomingMessage["type"], {
  capacity: number;
  windowMs: number;
}>> = MESSAGE_WORK_RATE_LIMITS;
void _workRateLimitTypeCheck;
function rawDataByteLength(raw: RawData): number {
  if (Buffer.isBuffer(raw)) return raw.length;
  if (Array.isArray(raw)) {
    return raw.reduce((total, chunk) => total + chunk.length, 0);
  }
  return raw.byteLength;
}

/** Every outbound frame on this socket goes through here — the one place that decides whether a
 *  message is sent sealed (binary, current protocol) or plain (text, legacy-update session). A
 *  send call site that forgets this and calls ws.send(json) directly would silently ship
 *  plaintext on an otherwise-encrypted session; centralizing it makes that a compile error
 *  instead (CallbackWebSocket/ws.send both accept string | Buffer, but nothing else in this file
 *  should construct the Buffer form). */
function encodeOutboundFrame(controlPlane: ControlPlaneWebSocketState | null, json: string): string | Buffer {
  return controlPlane ? sealControlPlaneWebSocketFrame(controlPlane, json) : json;
}

function rawDataToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

/** Currently-connected FiveM sockets, keyed by license id — lets a downstream event (browser ->
 *  FiveM, e.g. a WebRTC offer) reach the one open connection for that license. Populated on
 *  successful connect below, cleared on close. */
const fivemSockets = new Map<string, import("ws").WebSocket>();

type SocketPolicyState = {
  licenseId: string;
  clientVersion: string;
  bootId: string;
  sessionMode: IngressSessionMode;
  ws: import("ws").WebSocket;
  // Present for every session on the current AUTH_PROTOCOL_VERSION (the /auth exchange always
  // derives it); null only for a LEGACY_UPDATE_PROTOCOL_VERSION session, which never runs the key
  // exchange at all. Set once at connect time in the upgrade handler below and never reassigned.
  controlPlane: ControlPlaneWebSocketState | null;
  ownership: SocketOwnership;
  ownershipLost: boolean;
  ownershipRenewalTimer: NodeJS.Timeout | null;
  ownershipRenewalPromise: Promise<void> | null;
  inboundFence: SocketInboundFence;
  ready: boolean;
  pushReady: boolean;
  downstreamReady: boolean;
  initializing: boolean;
  refreshRequested: number;
  refreshApplied: number;
  refreshPromise: Promise<void> | null;
  lastSentRevision: number;
  pendingDownstream: Array<{
    message: string;
    bytes: number;
    delivery: DownstreamDeliveryMetadata | null;
    target: DownstreamSocketTarget | null;
  }>;
  pendingDownstreamBudget: PendingWorkBudget;
  downstreamQueue: Promise<void>;
};

const socketPolicyStates = new Map<string, SocketPolicyState>();

function isCurrentPolicySocket(state: SocketPolicyState): boolean {
  return (
    !state.ownershipLost
    &&
    fivemSockets.get(state.licenseId) === state.ws
    && socketPolicyStates.get(state.licenseId) === state
  );
}

function closeForOwnershipLoss(
  state: SocketPolicyState,
  reason: unknown
): void {
  if (state.ownershipLost) return;
  state.ownershipLost = true;
  state.inboundFence.seal();
  if (state.ownershipRenewalTimer) {
    clearInterval(state.ownershipRenewalTimer);
    state.ownershipRenewalTimer = null;
  }
  console.warn(`Ingress socket ownership lost for license ${state.licenseId}`, reason);
  if (state.ws.readyState === state.ws.OPEN) {
    state.ws.close(1008, "socket_ownership_lost");
  } else if (state.ws.readyState === state.ws.CONNECTING) {
    state.ws.terminate();
  }
}

/** Wires the shared refused-boot probe to this instance's live socket map. See
 *  `createIncumbentProbe` for why a refused upgrade is the right moment to challenge the
 *  incumbent instead of waiting for the next scheduled liveness tick. */
const probeIncumbentSocket = createIncumbentProbe((licenseId) => fivemSockets.get(licenseId));

/** A terminated incumbent releases its lease from its own close handler, which is asynchronous.
 *  Poll briefly rather than guessing a single delay. */
const OWNERSHIP_RECLAIM_TIMEOUT_MS = 1_500;
const OWNERSHIP_RECLAIM_POLL_MS = 100;

/**
 * Acquires the socket lease, reclaiming it in place from a dead previous boot.
 *
 * The refusal and the recovery belong in one request. Rejecting first and letting the resource come
 * back later means a full `/auth` per attempt - each one redeeming and discarding a single-use
 * session token - across the whole time the corpse survives. Since the session token for THIS
 * attempt has already been redeemed by the time we get here, sending the caller away is also the
 * most expensive possible answer. Returns null only when the incumbent proved it is alive, which is
 * the genuine concurrent-boot case the lease exists to refuse.
 */
async function acquireSocketOwnershipReclaiming(
  licenseId: string,
  bootId: string
): Promise<SocketOwnership | null> {
  const attempt = async (): Promise<SocketOwnership | null> => {
    try {
      return await acquireSocketOwnership(redis, licenseId, bootId);
    } catch (error) {
      if (error instanceof Error && error.message === "concurrent_boot_active") return null;
      throw error;
    }
  };

  const first = await attempt();
  if (first) return first;
  if (!(await probeIncumbentSocket(licenseId))) return null;

  const deadline = Date.now() + OWNERSHIP_RECLAIM_TIMEOUT_MS;
  for (;;) {
    const reclaimed = await attempt();
    if (reclaimed) {
      console.warn(
        `[ingress-auth] reclaimed socket lease for license ${licenseId} from a dead previous boot`
      );
      return reclaimed;
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => {
      setTimeout(resolve, OWNERSHIP_RECLAIM_POLL_MS).unref?.();
    });
  }
}

/**
 * How long the caller should actually wait before retrying a refused upgrade.
 *
 * The resource takes this `Retry-After` as a floor on its own reconnect backoff
 * (`requestedReconnectDelayMs`), so a flat lease-TTL answer is not a hint - it is a promise that
 * the next attempt is 15s away, whatever the lease really has left. That is what turned a refusal
 * into a fixed ~17s stall: two attempts a few hundred milliseconds apart, then silence until the
 * advertised deadline. Answer with the lease's real remaining time instead. A live incumbent keeps
 * renewing, so a genuine concurrent boot still gets told to wait roughly the full TTL and cannot
 * hammer this endpoint.
 */
async function remainingLeaseSeconds(licenseId: string): Promise<number> {
  const fallback = Math.ceil(SOCKET_OWNERSHIP_LEASE_TTL_MS / 1000);
  try {
    const pttl = await redis.pttl(ingressSocketOwnerKey(licenseId));
    // -1 (no expiry) and -2 (already gone) are both "do not trust this number".
    if (!Number.isFinite(pttl) || pttl <= 0) return 1;
    return Math.min(fallback, Math.max(1, Math.ceil(pttl / 1000)));
  } catch {
    return fallback;
  }
}

async function verifySocketOwnership(
  state: SocketPolicyState
): Promise<boolean> {
  if (!isCurrentPolicySocket(state)) return false;
  return enforceSocketOwnership(
    redis,
    state.ownership,
    (reason) => closeForOwnershipLoss(state, reason)
  );
}

function startSocketOwnershipRenewal(state: SocketPolicyState): void {
  const renew = () => {
    if (
      state.ownershipLost
      || state.ownershipRenewalPromise
      || !isCurrentPolicySocket(state)
    ) return;
    const renewal = (async () => {
      try {
        if (!(await renewSocketOwnership(redis, state.ownership))) {
          closeForOwnershipLoss(state, "lease_renewal_rejected");
        }
      } catch (error) {
        closeForOwnershipLoss(state, error);
      }
    })().finally(() => {
      if (state.ownershipRenewalPromise === renewal) {
        state.ownershipRenewalPromise = null;
      }
    });
    state.ownershipRenewalPromise = renewal;
  };
  state.ownershipRenewalTimer = setInterval(
    renew,
    SOCKET_OWNERSHIP_RENEW_INTERVAL_MS
  );
  state.ownershipRenewalTimer.unref();
}

function closeForPolicySyncFailure(state: SocketPolicyState, error: unknown): void {
  console.error(`Failed to reconcile policy for license ${state.licenseId}`, error);
  state.inboundFence.seal();
  if (isCurrentPolicySocket(state)) {
    try {
      state.ws.terminate();
    } catch (terminateError) {
      console.error(
        `Failed to terminate policy-failed socket for ${state.licenseId}`,
        terminateError
      );
    }
  }
}

async function drainPolicyRefreshes(state: SocketPolicyState): Promise<void> {
  while (
    state.ready
    && state.pushReady
    && isCurrentPolicySocket(state)
    && state.refreshApplied < state.refreshRequested
  ) {
    const target = state.refreshRequested;
    if (!(await verifySocketOwnership(state))) return;
    const snapshot = await loadLicensePolicySnapshot(state.licenseId, state.clientVersion);
    if (!snapshot) throw new Error("license_not_found");
    if (!(await verifySocketOwnership(state))) return;

    setGameplayProofEnabled(state.licenseId, snapshot.gameplayProofEnabled);
    if (
      snapshot.policyRevision > state.lastSentRevision
      && state.ws.readyState === state.ws.OPEN
    ) {
      state.ws.send(encodeOutboundFrame(state.controlPlane, JSON.stringify({
        type: "configuration:update",
        ...snapshot,
      })));
      state.lastSentRevision = snapshot.policyRevision;
    }
    state.refreshApplied = target;
  }
}

function startPolicyRefresh(state: SocketPolicyState): void {
  if (
    !state.ready
    || state.initializing
    || state.refreshPromise
    || !isCurrentPolicySocket(state)
  ) return;
  const refresh = drainPolicyRefreshes(state)
    .catch((error) => {
      closeForPolicySyncFailure(state, error);
    })
    .finally(() => {
      if (state.refreshPromise === refresh) state.refreshPromise = null;
      if (
        state.ready
        && isCurrentPolicySocket(state)
        && state.refreshApplied < state.refreshRequested
      ) {
        startPolicyRefresh(state);
      }
    });
  state.refreshPromise = refresh;
}

/** Redis configuration messages are wake-up hints only. Their body is ignored; every wake-up
 * resolves the latest full snapshot from Postgres. A generation counter makes a notification
 * arriving during an in-flight query trigger another read instead of being coalesced away. */
function requestPolicyRefresh(licenseId: string): void {
  const state = socketPolicyStates.get(licenseId);
  if (!state || state.sessionMode !== "full" || !state.inboundFence.isOpen()) return;
  state.refreshRequested += 1;
  startPolicyRefresh(state);
}

downstreamSubscriber.psubscribe(
  `${DOWNSTREAM_PREFIX}*${DOWNSTREAM_SUFFIX}`,
  `${INGRESS_SOCKET_OWNER_TAKEOVER_CHANNEL_PREFIX}*`
).catch((err) => {
  console.error("Failed to subscribe to downstream channels", err);
});

downstreamSubscriber.on("error", (error) => {
  console.error("Ingress downstream subscriber failed", error);
  for (const state of socketPolicyStates.values()) {
    closeForOwnershipLoss(state, error);
  }
});

async function acknowledgeDownstreamDelivery(
  state: SocketPolicyState,
  delivery: DownstreamDeliveryMetadata,
  target: DownstreamSocketTarget,
  allowSealedInbound = false
): Promise<boolean> {
  if (
    !socketOwnershipMatchesTarget(state.ownership, target)
    || !canAcknowledgeThroughInboundFence(state.inboundFence, allowSealedInbound)
    || !(await verifySocketOwnership(state))
  ) {
    return false;
  }
  try {
    const subscribers = await publishIfSocketOwnerCurrent(
      redis,
      state.ownership,
      delivery.ackChannel,
      encodeDownstreamDeliveryAck(delivery, state.licenseId)
    );
    if (subscribers < 1) {
      console.warn(`Downstream delivery ACK had no subscriber for license ${state.licenseId}`);
    }
    return subscribers > 0;
  } catch (error) {
    closeForOwnershipLoss(state, error);
    return false;
  }
}

/**
 * Sends only through the socket that still owns this license in the current ingress process.
 * Delivery is acknowledged after ws confirms that it accepted the frame. A socket superseded
 * while the callback is pending cannot acknowledge the new command.
 */
async function forwardToCurrentSocket(
  state: SocketPolicyState,
  message: string,
  delivery: DownstreamDeliveryMetadata,
  target: DownstreamSocketTarget
): Promise<boolean> {
  if (
    !socketOwnershipMatchesTarget(state.ownership, target)
    || !(await verifySocketOwnership(state))
    || state.ws.readyState !== state.ws.OPEN
  ) {
    return false;
  }

  const sendError = await sendWithCallbackTimeout(state.ws, encodeOutboundFrame(state.controlPlane, message));
  if (sendError) {
    console.warn(`Failed to send downstream event for license ${state.licenseId}`, sendError);
    if (
      sendError.message !== "downstream_send_callback_timeout"
      && isCurrentPolicySocket(state)
      && state.ws.readyState === state.ws.OPEN
    ) {
      state.ws.close(1011, "downstream_send_failed");
    }
    return false;
  }

  try {
    return await acknowledgeDownstreamDelivery(state, delivery, target);
  } catch (ackError) {
    closeForOwnershipLoss(state, ackError);
    return false;
  }
}

function enqueueDownstreamForward(
  state: SocketPolicyState,
  message: string,
  bytes: number,
  delivery: DownstreamDeliveryMetadata,
  target: DownstreamSocketTarget
): void {
  if (!reservePendingWork(state.pendingDownstreamBudget, bytes)) {
    closeForPolicySyncFailure(state, new Error("pending_downstream_overflow"));
    return;
  }
  const queued = state.downstreamQueue.then(async () => {
    await forwardToCurrentSocket(state, message, delivery, target);
  }).catch((error) => {
    closeForPolicySyncFailure(state, error);
  });
  state.downstreamQueue = queued.finally(() => {
    releasePendingWork(state.pendingDownstreamBudget, bytes);
  });
}

downstreamSubscriber.on("pmessage", (_pattern, channel, message) => {
  if (channel.startsWith(INGRESS_SOCKET_OWNER_TAKEOVER_CHANNEL_PREFIX)) {
    const licenseId = channel.slice(INGRESS_SOCKET_OWNER_TAKEOVER_CHANNEL_PREFIX.length);
    const state = socketPolicyStates.get(licenseId);
    if (state) {
      // The ownership SET/PUBLISH is atomic inside Redis, but the acquiring command connection
      // and this Pub/Sub connection are independent TCP streams. A delayed notification for A can
      // therefore arrive locally after B's acquire reply already installed B. Treat every notice
      // only as a wake-up and reconcile against the lease key, which remains the source of truth.
      void verifySocketOwnership(state);
    }
    return;
  }
  if (!channel.startsWith(DOWNSTREAM_PREFIX) || !channel.endsWith(DOWNSTREAM_SUFFIX)) return;
  const licenseId = channel.slice(DOWNSTREAM_PREFIX.length, -DOWNSTREAM_SUFFIX.length);
  const messageBytes = Buffer.byteLength(message, "utf8");
  if (messageBytes > MAX_DOWNSTREAM_EVENT_BYTES) {
    const policyState = socketPolicyStates.get(licenseId);
    if (policyState) {
      closeForPolicySyncFailure(policyState, new Error("downstream_message_too_large"));
    }
    return;
  }

  if (!socketPolicyStates.has(licenseId)) return;
  const decoded = decodeDownstreamMessage(message);
  if (!decoded) return;

  // session:invalidate is handled here, not forwarded to the FiveM client - there's no Lua-side
  // handler for it and none is needed: the whole point is that this socket was authenticated
  // against a License row (serverIp/isBanned) that a Panel action just changed. The session was
  // never re-checked against the DB after the WS upgrade (see the comment above license.serverIp
  // in the upgrade handler below), so without this, an already-open connection from an old/now-
  // unpinned or newly-banned IP would just keep running under its stale in-memory license snapshot
  // until it happened to disconnect on its own.
  if (decoded.event.type === "configuration:update") {
    requestPolicyRefresh(licenseId);
    return;
  }

  const policyState = socketPolicyStates.get(licenseId);
  if (!policyState || !isCurrentPolicySocket(policyState)) return;
  const ws = policyState.ws;

  if (decoded.event.type === "session:invalidate") {
    // Stop both newly-arriving and already-queued work before any asynchronous ACK round-trip.
    // A graceful close alone can remain in CLOSING for ws's close timeout while still receiving
    // frames, so administrative invalidation uses transport termination after ACK publication.
    policyState.inboundFence.seal();
    if (ws.readyState !== ws.OPEN) return;
    if (
      decoded.delivery
      && decoded.target
      && socketOwnershipMatchesTarget(policyState.ownership, decoded.target)
    ) {
      void acknowledgeDownstreamDelivery(
        policyState,
        decoded.delivery,
        decoded.target,
        true
      ).finally(() => {
        ws.terminate();
      });
      return;
    }
    // Raw administrative invalidations deliberately close every local generation. A required
    // invalidation targeted at a newer owner also closes this stale local socket, but cannot ACK.
    ws.terminate();
    return;
  }

  if (!policyState.inboundFence.isOpen()) return;
  if (!decoded.delivery || !decoded.target) return;
  if (!socketOwnershipMatchesTarget(policyState.ownership, decoded.target)) {
    void verifySocketOwnership(policyState);
    return;
  }

  if (!policyState.downstreamReady) {
    // `connected` must be the first frame (ingress.js enforces that). Buffer the very short
    // registration-to-DB-snapshot window rather than letting a console/WebRTC push tear down an
    // otherwise valid connection. A bound turns an abnormal Redis flood into a clean reconnect.
    if (!reservePendingWork(policyState.pendingDownstreamBudget, messageBytes)) {
      closeForPolicySyncFailure(policyState, new Error("pending_downstream_overflow"));
      return;
    }
    policyState.pendingDownstream.push({
      message: decoded.forwardMessage,
      bytes: messageBytes,
      delivery: decoded.delivery,
      target: decoded.target,
    });
    return;
  }

  enqueueDownstreamForward(
    policyState,
    decoded.forwardMessage,
    messageBytes,
    decoded.delivery,
    decoded.target
  );
});

async function handlePolicyReconciliation(licenseId: string, clientVersion: string): Promise<HandlerResult> {
  const snapshot = await loadLicensePolicySnapshot(licenseId, clientVersion);
  if (!snapshot) return { ok: false, error: "license_not_found" };
  setGameplayProofEnabled(licenseId, snapshot.gameplayProofEnabled);
  return { ok: true, data: snapshot };
}

async function routeMessage(
  license: License,
  message: IncomingMessage,
  sessionMode: IngressSessionMode,
  protocolVersion: number,
  clientVersion: string,
): Promise<HandlerResult> {
  if (sessionMode === "update_only" && message.type !== "getUpdate" && !isUpdateOnlyNotice(message)) {
    return { ok: false, error: "update_only_session" };
  }
  switch (message.type) {
    case "heartbeat": {
      const heartbeat = await handleHeartbeat(license, message.payload);
      if (!heartbeat.ok) return heartbeat;
      // A full authoritative snapshot on every normal heartbeat repairs a completely lost Redis
      // notification without requiring the client to notice a revision gap first.
      const snapshot = toLicensePolicySnapshot(license, clientVersion);
      setGameplayProofEnabled(license.id, snapshot.gameplayProofEnabled);
      return { ok: true, data: snapshot };
    }
    case "healthReport":
      return handleHealthReport(license, message.payload);
    case "players":
      return handlePlayers(license, message.payload);
    case "playerState":
      return handlePlayerState(license, message.payload);
    case "playerScreenshot":
      return handlePlayerScreenshot(license, message.payload);
    case "ban":
      return handleBan(license, message.payload);
    case "unban":
      return handleUnban(license, message.payload);
    case "logs":
      return handleLogs(license, message.payload);
    case "devLogs":
      return handleDevLogs(license, message.payload);
    case "blacklist":
      return handleBlacklist(license, message.payload);
    case "webrtcClientEvent":
      return handleWebrtcClientEvent(license, message.payload);
    case "webrtcLivenessProbeRequest":
      return handleHeartbeatWebrtcProbeRequest(license, message.payload);
    case "nativeWatch":
      return handleNativeWatch(license, message.payload);
    case "evidenceStart":
      return handleEvidenceStart(license, message.payload);
    case "evidenceChunk":
      return handleEvidenceChunk(license, message.payload);
    case "evidenceFinalize":
      return handleEvidenceFinalize(license, message.payload);
    case "evidenceUpload":
      return handleEvidenceUpload(license, message.payload);
    case "getBans":
      return handleGetBans(license);
    case "checkSteamBan":
      return handleCheckSteamBan(license, message.payload);
    case "lookupCountry":
      return handleLookupCountry(license, message.payload);
    case "getBanEvidence":
      return handleGetBanEvidence(license, message.payload);
    case "ingameQuery":
      return handleIngameQuery(license, message.payload);
    case "proposeEventRoutes":
      return handleProposeEventRoutes(license, message.payload);
    case "getEventRoutes":
      return handleGetEventRoutes(license);
    case "getPolicy":
      return handlePolicyReconciliation(license.id, clientVersion);
    case "getUpdate": {
      const update = await handleGetUpdate(license, message.payload);
      if (
        protocolVersion === LEGACY_UPDATE_PROTOCOL_VERSION
        && (
          !update.ok
          || !update.data
          || typeof update.data !== "object"
          || (update.data as { upToDate?: unknown }).upToDate !== false
        )
      ) {
        return { ok: false, error: "protocol_upgrade_required" };
      }
      return update;
    }
    case "reportIntegrity":
      return handleReportIntegrity(license, message.payload);
    default:
      return { ok: false, error: "unknown_message_type" };
  }
}

/**
 * The ingress-api's session layer: a FiveM server proves its enrolled Ed25519 installation key
 * through a single-use challenge while the source IP remains pinned to the license. POST /auth
 * returns a one-time token that must be opened within 45 seconds. Once connected, the token is
 * consumed — the socket itself is the credential for its whole
 * lifetime, no further signing needed per message. Closing the socket ends the session; the
 * FiveM client must re-auth to get a fresh token for a new connection (see AGENTS.md).
 */
export function attachIngressWebSocket(server: Server): WebSocketServer {
  const wss = createIngressWebSocketServer();
  const preauthUpgradeLimiter = createBoundedKeyedFixedWindow(
    PREAUTH_UPGRADE_RATE_BURST,
    PREAUTH_UPGRADE_RATE_WINDOW_MS,
    PREAUTH_UPGRADE_RATE_MAX_KEYS
  );

  server.on("upgrade", (req, socket, head) => {
    const releaseRawSocketGuard = attachRawUpgradeErrorGuard(socket);
    void runUpgradeSafely(socket, async () => {
    const url = claimIngressUpgrade(socket, req.url);
    if (!url) return;

    const callerIp = resolveCallerIp(req);
    const callerRateLimitKey = resolveCallerRateLimitKey(req);
    if (
      !callerIp
      || !consumeBoundedKeyedFixedWindow(
        preauthUpgradeLimiter,
        callerRateLimitKey,
        Date.now()
      )
    ) {
      rejectIngressUpgrade(
        socket,
        "upgrade_rate_limited",
        Math.ceil(PREAUTH_UPGRADE_RATE_WINDOW_MS / 1000)
      );
      return;
    }

    // Tokens never belong in the request target: reverse proxies commonly retain it in access
    // logs. `claimIngressUpgrade` rejects every query. Authorization is carried either in one
    // exact Bearer header (`ws` client) or one exact subprotocol (standards WebSocket fallback).
    const credential = sessionCredentialFromUpgradeHeaders(
      req.headers.authorization,
      req.headers["sec-websocket-protocol"]
    );
    if (!credential) {
      rejectIngressUpgrade(socket, "missing_session_credential");
      return;
    }

    // Resolve the active IP-bound license before touching token state. A stolen token presented
    // from another host can neither consume the victim's token nor blacklist the victim.
    const callerLicense = await findLicenseByCallerIp(callerIp);
    if (!callerLicense.ok) {
      console.warn(
        `[ingress-auth] rejected WebSocket caller before token redemption (${callerLicense.error})`
      );
      // POST /auth already answers with these exact codes, so echoing them here discloses nothing
      // new while letting the resource print an actionable message instead of a bare 502.
      rejectIngressUpgrade(
        socket,
        callerLicense.error === "license_banned"
          || callerLicense.error === "license_expired"
          || callerLicense.error === "no_license_for_ip"
          ? callerLicense.error
          : "session_binding_rejected"
      );
      return;
    }
    const license = callerLicense.license;
    const redemption = await redeemSessionToken(redis, credential.token, license.id);
    if (redemption.status !== "redeemed") {
      // Replays and mismatches are rejected and logged, never converted into a permanent license
      // punishment: possession alone does not prove which host exposed or retried the token.
      console.warn(
        `[ingress-auth] rejected session token for license ${license.id} (${redemption.status})`
      );
      // Collapsed on purpose: "replayed" vs "unknown" would tell a token holder which of the two
      // it presented, and that distinction is worth nothing to a legitimate resource.
      rejectIngressUpgrade(socket, "session_token_rejected");
      return;
    }

    const authenticatedSession = redemption.session;
    const legacyUpdateSession =
      authenticatedSession.protocolVersion === LEGACY_UPDATE_PROTOCOL_VERSION;
    const validProtocolBinding = legacyUpdateSession
      ? authenticatedSession.sessionMode === "update_only"
        && authenticatedSession.policySchemaVersion === 0
      : authenticatedSession.protocolVersion === AUTH_PROTOCOL_VERSION
        && authenticatedSession.policySchemaVersion === POLICY_SCHEMA_VERSION;
    if (
      authenticatedSession.callerIp !== normalizeIp(callerIp)
      || !validProtocolBinding
      || (
        credential.protocolVersion !== undefined
        && credential.protocolVersion !== authenticatedSession.protocolVersion
      )
    ) {
      console.warn(`[ingress-auth] rejected stale session for license ${license.id}`);
      rejectIngressUpgrade(socket, "session_binding_rejected");
      return;
    }

    // A current-protocol session always completed the control-plane key exchange at /auth (see
    // auth.ts's handleEncryptedAuth) — controlPlane is set there and nowhere else. A legacy-update
    // session never runs that exchange and must stay unencrypted (see control-plane-crypto.ts's
    // module comment for why there is no key to encrypt with in that path). Either shape other
    // than these two means the session record does not match the protocol it claims and must be
    // refused before a socket carrying no real confidentiality/authentication is ever handed out.
    let controlPlaneState: ControlPlaneWebSocketState | null = null;
    if (legacyUpdateSession) {
      if (authenticatedSession.controlPlane) {
        console.warn(`[ingress-auth] rejected legacy session with unexpected control-plane keys for license ${license.id}`);
        rejectIngressUpgrade(socket, "session_binding_rejected");
        return;
      }
    } else {
      if (!authenticatedSession.controlPlane) {
        console.warn(`[ingress-auth] rejected session missing control-plane keys for license ${license.id}`);
        rejectIngressUpgrade(socket, "session_binding_rejected");
        return;
      }
      try {
        controlPlaneState = createControlPlaneWebSocketState(authenticatedSession.controlPlane);
      } catch (error) {
        console.error(`[ingress-auth] failed to initialize control-plane state for license ${license.id}`, error);
        rejectIngressUpgrade(socket, "session_binding_rejected");
        return;
      }
    }

    // Successful redemption is now bound atomically to this already-validated license id.
    // A different resource boot cannot take the lease over while the previous one is still held.
    // That is deliberate, but it is a routine, self-healing condition on restart - not a fault -
    // so it gets its own answer (409 + Retry-After) instead of falling through to the generic
    // catch below, which used to destroy the socket silently and surface as a 502.
    const ownership = await acquireSocketOwnershipReclaiming(
      license.id,
      authenticatedSession.bootId
    );
    if (!ownership) {
      console.warn(
        `[ingress-auth] refused upgrade for license ${license.id}: previous resource boot still holds the socket lease`
      );
      rejectIngressUpgrade(
        socket,
        "concurrent_boot_active",
        await remainingLeaseSeconds(license.id)
      );
      return;
    }
    // The reclaim above can wait a few seconds. If the caller gave up in the meantime there is
    // nothing left to upgrade, and the lease we just took must not be stranded.
    if (socket.destroyed) {
      await releaseSocketOwnership(redis, ownership).catch(() => false);
      return;
    }
    let ownershipTransferred = false;
    const ownershipTransferGuard = createOwnershipTransferGuard(
      socket,
      async () => {
        await releaseSocketOwnership(redis, ownership).catch((error) => {
        console.error(`Failed to release unclaimed socket ownership for ${license.id}`, error);
          return false;
        });
      }
    );

    try {
      releaseRawSocketGuard();
      wss.handleUpgrade(req, socket, head, (ws) => {
      ownershipTransferred = true;
      ownershipTransferGuard.transfer();
      attachWebSocketErrorCleanup(ws);
      // Stops the ownership renewal below from keeping a dead peer's lease alive, which is what
      // locked the next boot out with `concurrent_boot_active`.
      attachWebSocketLiveness(ws, () => {
        console.warn(
          `[ingress-auth] terminating unresponsive socket for license ${license.id} (missed liveness pings)`
        );
      });
      // Cap concurrent sockets per license at 1, newest wins — a stale connection (network drop
      // the other side never saw, or a reconnect that raced this one) shouldn't get to sit open
      // forever alongside the new one. The old socket's own "close" handler below is a no-op
      // here since fivemSockets already points at the new ws by the time it fires.
      const existing = fivemSockets.get(license.id);
      const existingState = socketPolicyStates.get(license.id);
      if (existingState) {
        closeForOwnershipLoss(existingState, "superseded_by_new_connection");
      }
      if (existing && existing.readyState === existing.OPEN) {
        existing.close(1000, "superseded_by_new_connection");
      }

      fivemSockets.set(license.id, ws);
      const policyState: SocketPolicyState = {
        licenseId: license.id,
        clientVersion: authenticatedSession.clientVersion,
        bootId: authenticatedSession.bootId,
        sessionMode: authenticatedSession.sessionMode,
        ws,
        controlPlane: controlPlaneState,
        ownership,
        ownershipLost: false,
        ownershipRenewalTimer: null,
        ownershipRenewalPromise: null,
        inboundFence: createSocketInboundFence(),
        ready: false,
        pushReady: false,
        downstreamReady: false,
        initializing: true,
        refreshRequested: 0,
        refreshApplied: 0,
        refreshPromise: null,
        lastSentRevision: -1,
        pendingDownstream: [],
        pendingDownstreamBudget: createPendingWorkBudget(
          MAX_PENDING_DOWNSTREAM_EVENTS,
          MAX_PENDING_DOWNSTREAM_BYTES
        ),
        downstreamQueue: Promise.resolve(),
      };
      socketPolicyStates.set(license.id, policyState);
      startSocketOwnershipRenewal(policyState);
      let activeLicense = license;
      let connectionInitialized = false;
      let sessionRevalidationPromise: Promise<boolean> | null = null;

      const revalidateActiveSession = (): Promise<boolean> => {
        if (sessionRevalidationPromise) return sessionRevalidationPromise;
        const revalidation: Promise<boolean> = (async () => {
          try {
            if (!(await verifySocketOwnership(policyState))) return false;
            const current = await revalidateLicenseSession(activeLicense.id, callerIp);
            if (!current) {
              policyState.inboundFence.seal();
              if (isCurrentPolicySocket(policyState) && ws.readyState === ws.OPEN) {
                ws.terminate();
              }
              return false;
            }
            if (!(await verifySocketOwnership(policyState))) return false;
            activeLicense = current;
            return true;
          } catch (error) {
            closeForPolicySyncFailure(policyState, error);
            return false;
          }
        })().finally(() => {
          if (sessionRevalidationPromise === revalidation) {
            sessionRevalidationPromise = null;
          }
        });
        sessionRevalidationPromise = revalidation;
        return revalidation;
      };

      // Heartbeats perform this same check, while the timer prevents a client that stops sending
      // them from retaining a session after a lost invalidate publish.
      const sessionValidationTimer = setInterval(() => {
        if (connectionInitialized) void revalidateActiveSession();
      }, SESSION_REVALIDATE_INTERVAL_MS);
      sessionValidationTimer.unref();

      // Per-socket message-rate buckets (see MSG_RATE_*/EVIDENCE_RATE_* above). Each refills to
      // full once its own window elapses. Evidence messages draw from their own bucket so a
      // capture upload can never starve (or be starved by) routine heartbeat/playerState/ban
      // traffic sharing this same socket.
      const bucketStartedAt = Date.now();
      const msgRateBucket = createFixedWindowTokenBucket(
        MSG_RATE_BURST,
        bucketStartedAt
      );
      const evidenceRateBucket = createFixedWindowTokenBucket(
        EVIDENCE_RATE_BURST,
        bucketStartedAt
      );
      const workRateBuckets = new Map<
        keyof typeof MESSAGE_WORK_RATE_LIMITS,
        FixedWindowTokenBucket
      >(
        Object.keys(MESSAGE_WORK_RATE_LIMITS).map((type) => [
          type as keyof typeof MESSAGE_WORK_RATE_LIMITS,
          createFixedWindowTokenBucket(
            MESSAGE_WORK_RATE_LIMITS[type as keyof typeof MESSAGE_WORK_RATE_LIMITS].capacity,
            bucketStartedAt
          ),
        ])
      );
      const routinePendingBudget = createPendingWorkBudget(
        MAX_PENDING_ROUTINE_MESSAGES,
        MAX_PENDING_ROUTINE_BYTES
      );
      const evidencePendingBudget = createPendingWorkBudget(
        MAX_PENDING_EVIDENCE_MESSAGES,
        MAX_PENDING_EVIDENCE_BYTES
      );

      // Register the socket BEFORE this fresh read. A mutation between the pre-upgrade license
      // check and registration can no longer fall into a blind window: its Redis wake-up is
      // buffered in refreshRequested while ready=false, and this query itself sees mutations
      // whose notification was already lost. Inbound frames wait on the same initialization.
      const connectionReady: Promise<void> = (async () => {
        try {
          if (!(await verifySocketOwnership(policyState))) return;
          const current = await revalidateLicenseSession(license.id, callerIp);
          if (!current) {
            policyState.inboundFence.seal();
            if (isCurrentPolicySocket(policyState)) ws.terminate();
            return;
          }
          if (
            !(await verifySocketOwnership(policyState))
            || ws.readyState !== ws.OPEN
          ) return;

          activeLicense = current;
          // A second read after local socket registration supplies the freshest policy for the
          // mandatory first `connected` frame. Redis events received around either read remain
          // queued for reconciliation once the FXServer proves its Lua auth path has resumed.
          const snapshot = await loadLicensePolicySnapshot(license.id, authenticatedSession.clientVersion);
          if (!snapshot) {
            policyState.inboundFence.seal();
            ws.terminate();
            return;
          }
          if (
            !(await verifySocketOwnership(policyState))
            || ws.readyState !== ws.OPEN
          ) return;
          setGameplayProofEnabled(license.id, snapshot.gameplayProofEnabled);
          ws.send(encodeOutboundFrame(policyState.controlPlane, JSON.stringify(legacyUpdateSession
            ? {
              type: "connected",
              serverName: current.serverName,
              ...snapshot,
            }
            : {
              type: "connected",
              serverName: current.serverName,
              protocolVersion: AUTH_PROTOCOL_VERSION,
              policySchemaVersion: POLICY_SCHEMA_VERSION,
              sessionMode: authenticatedSession.sessionMode,
              ...snapshot,
            })));
          policyState.lastSentRevision = snapshot.policyRevision;
          policyState.ready = true;
          // Do not emit any push yet. `connected` resolving inside ingress.js precedes delivery of
          // the async result back into Lua; a push here could overtake that bridge and be rejected
          // as pre-auth. The first valid inbound request below is the readiness barrier.
          policyState.refreshRequested += 1;
          connectionInitialized = true;
        } catch (error) {
          closeForPolicySyncFailure(policyState, error);
        }
      })();

      const enableDownstreamPushes = async (): Promise<boolean> => {
        if (policyState.downstreamReady) return true;
        if (!connectionInitialized || !isCurrentPolicySocket(policyState)) return false;
        policyState.pushReady = true;
        try {
          if (
            authenticatedSession.serverName
            && authenticatedSession.serverName !== activeLicense.serverName
          ) {
            const updatedName = await db.license.updateMany({
              where: { id: activeLicense.id },
              data: { serverName: authenticatedSession.serverName },
            });
            if (updatedName.count !== 1) throw new Error("server_name_session_fence_failed");
            activeLicense = { ...activeLicense, serverName: authenticatedSession.serverName };
          }
          if (policyState.sessionMode === "update_only") {
            while (policyState.pendingDownstream.length > 0) {
              const pending = policyState.pendingDownstream.shift()!;
              releasePendingWork(policyState.pendingDownstreamBudget, pending.bytes);
            }
            policyState.downstreamReady = true;
            policyState.initializing = false;
            return true;
          }
          // Policy is always reconciled before any queued console/WebRTC/native-watch command.
          await drainPolicyRefreshes(policyState);
          if (
            !(await verifySocketOwnership(policyState))
            || ws.readyState !== ws.OPEN
          ) return false;
          while (policyState.pendingDownstream.length > 0) {
            const pending = policyState.pendingDownstream.shift()!;
            try {
              if (
                !pending.delivery
                || !pending.target
                || !(await forwardToCurrentSocket(
                  policyState,
                  pending.message,
                  pending.delivery,
                  pending.target
                ))
              ) {
                throw new Error("downstream_socket_unavailable");
              }
            } finally {
              releasePendingWork(policyState.pendingDownstreamBudget, pending.bytes);
            }
          }
          policyState.downstreamReady = true;
          policyState.initializing = false;
          startPolicyRefresh(policyState);
          // The in-game panel handshake: a resource only sends `ingameQuery` after it saw this on the
          // current socket, because an older ingress-api closes the socket on an unknown message type.
          // Older resources ignore the unknown push type. Best effort; the next socket sends it again.
          if (ws.readyState === ws.OPEN) {
            ws.send(encodeOutboundFrame(policyState.controlPlane, JSON.stringify({ type: INGAME_REFRESH_PUSH_TYPE })));
          }
          return true;
        } catch (error) {
          closeForPolicySyncFailure(policyState, error);
          return false;
        }
      };

      // Messages on this connection must be handled strictly in arrival order, one fully finished
      // before the next starts. `ws.on("message", async (raw) => {...})` alone does NOT give you
      // that: Node's EventEmitter fires a brand-new, concurrent invocation of an async listener for
      // every event — it never waits for a previous invocation's promise to settle. That raced
      // evidenceStart (which does real filesystem I/O - mkdir + two writeFile calls - before ever
      // calling evidenceUploads.set(...)) against the evidenceChunk messages the client sends
      // immediately afterward: a chunk's synchronous, near-instant Map lookup could run and get
      // rejected as "invalid_capture_state" before evidenceStart's own await chain had finished
      // registering the capture. Confirmed in production logs 2026-07-22: every single chunk of a
      // real capture was rejected this way, all within ~3.5s of its evidenceStart. Chaining every
      // message through this per-socket promise queue serializes handling without blocking other
      // connections, which fixes the race without reintroducing head-of-line blocking across
      // different licenses.
      let messageQueue: Promise<void> = connectionReady;
      let acceptingMessages = true;
      // What the closing code knew about why (which message type tripped a budget), for the single
      // operator log line the close handler writes. Never sent to the peer.
      let closeNote: string | null = null;

      ws.on("message", (raw, isBinary) => {
        if (!acceptingMessages || !policyState.inboundFence.isOpen()) return;
        if (!connectionInitialized || !isCurrentPolicySocket(policyState)) {
          acceptingMessages = false;
          if (ws.readyState === ws.OPEN) ws.close(1008, "message_before_ready");
          return;
        }

        const rawBytes = rawDataByteLength(raw);
        // The WebSocket receiver already caps frames at 3 MiB. Refuse anything beyond the largest
        // 2 MiB application exception before paying decrypt/JSON.parse cost; the parsed message
        // below then selects the tighter per-message limit. The control-plane wire format's
        // per-frame overhead (one version byte + a 16-byte GCM tag) is negligible against this
        // ceiling, so it needs no separate accounting here.
        if (
          rawBytes
          > Math.max(
            INGRESS_INTEGRITY_FRAME_MAX_BYTES,
            INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES
          )
        ) {
          acceptingMessages = false;
          if (ws.readyState === ws.OPEN) ws.close(1009, "message_too_large");
          return;
        }

        // A current-protocol session must speak exclusively binary/encrypted frames from here on;
        // a legacy-update session must speak exclusively plaintext/text ones, exactly as before
        // this layer existed. Either session type receiving the other frame kind is rejected
        // below, same as a decrypt failure.
        const plaintext: string | null = policyState.controlPlane
          ? (isBinary ? openControlPlaneWebSocketFrame(policyState.controlPlane, rawDataToBuffer(raw)) : null)
          : (isBinary ? null : raw.toString());
        if (plaintext === null) {
          acceptingMessages = false;
          // Deliberately NOT anti-crack tamper evidence (unlike the invalid_json case just below,
          // which operates on payload this step has already cryptographically authenticated).
          // This layer has not yet been through a live FXServer rollout; a bug on this side
          // producing a spurious decrypt failure must not blacklist every connecting license at
          // once. A genuinely malicious client gains nothing from this beyond a forced reconnect
          // either way — it cannot recover this session, and a fresh one needs a fresh key
          // exchange. Revisit promoting this to a blacklist trigger once proven in production.
          console.warn(`[control-plane] rejected malformed inbound frame for license ${activeLicense.id}`);
          if (ws.readyState === ws.OPEN) ws.close(1008, "control_plane_frame_rejected");
          return;
        }

        const parsedMessage = parseIncomingMessage(plaintext);
        if (!parsedMessage.ok) {
          acceptingMessages = false;
          void (async () => {
            if (!(await verifySocketOwnership(policyState))) return;
            if (parsedMessage.error === "invalid_json") {
              await blacklistLicense(
                activeLicense.id,
                "malformed JSON frame on authenticated ingress socket"
              );
            }
            if (ws.readyState === ws.OPEN) {
              ws.close(1008, "invalid_message_envelope");
            }
          })().catch((error) => {
            console.error("Failed to reject malformed ingress frame", error);
            if (ws.readyState === ws.OPEN) ws.close(1011, "frame_rejection_failed");
          });
          return;
        }
        const message: IncomingMessage = parsedMessage.message;
        const isEvidenceMessage = EVIDENCE_MESSAGE_TYPES.has(message.type);
        if (!isIncomingMessageFrameSizeAllowed(message, rawBytes)) {
          acceptingMessages = false;
          const closeReason = message.type === "reportIntegrity"
            ? "integrity_message_too_large"
            : isEvidenceMessage
              ? "evidence_message_too_large"
              : "message_too_large";
          if (ws.readyState === ws.OPEN) ws.close(1009, closeReason);
          return;
        }

        const now = Date.now();
        const withinRateLimit = isEvidenceMessage
          ? consumeFixedWindowToken(
              evidenceRateBucket,
              EVIDENCE_RATE_BURST,
              EVIDENCE_RATE_WINDOW_MS,
              now
            )
          : consumeFixedWindowToken(
              msgRateBucket,
              MSG_RATE_BURST,
              MSG_RATE_WINDOW_MS,
              now
            );
        if (!withinRateLimit) {
          acceptingMessages = false;
          closeNote = `type=${String(message.type)}`;
          if (ws.readyState === ws.OPEN) ws.close(1008, "message_rate_exceeded");
          return;
        }

        const workLimit = MESSAGE_WORK_RATE_LIMITS[
          message.type as keyof typeof MESSAGE_WORK_RATE_LIMITS
        ];
        if (workLimit) {
          const workBucket = workRateBuckets.get(
            message.type as keyof typeof MESSAGE_WORK_RATE_LIMITS
          );
          if (
            !workBucket
            || !consumeFixedWindowToken(
              workBucket,
              workLimit.capacity,
              workLimit.windowMs,
              now
            )
          ) {
            acceptingMessages = false;
            closeNote = `type=${String(message.type)}`;
            if (ws.readyState === ws.OPEN) ws.close(1008, "message_work_rate_exceeded");
            return;
          }
        }

        const pendingBudget = isEvidenceMessage
          ? evidencePendingBudget
          : routinePendingBudget;
        if (!reservePendingWork(pendingBudget, rawBytes)) {
          acceptingMessages = false;
          closeNote = `type=${String(message.type)}`;
          if (ws.readyState === ws.OPEN) ws.close(1013, "message_backlog_exceeded");
          return;
        }

        const handleMessage = async (): Promise<void> => {
          if (!policyState.inboundFence.isOpen()) return;
          if (!(await verifySocketOwnership(policyState))) return;

          // Any valid request proves that ingress.js's `connected` result crossed the JS->Lua
          // bridge and Lua resumed far enough to call an export. Only now may unsolicited pushes
          // be delivered without overtaking authConfigurationReady.
          if (!(await enableDownstreamPushes())) return;

          if (message.type === "heartbeat" && !(await revalidateActiveSession())) return;
          if (!policyState.inboundFence.isOpen()) return;
          if (!(await verifySocketOwnership(policyState))) return;

          let result: HandlerResult;
          try {
            result = await routeMessage(
              activeLicense,
              message,
              authenticatedSession.sessionMode,
              authenticatedSession.protocolVersion,
              authenticatedSession.clientVersion,
            );
          } catch (error) {
            // A database/network failure must still settle the FiveM request. Leaving it to the
            // outer queue catch only logs the exception and makes the caller wait for its timeout,
            // which previously misclassified a rejected ban as an offline queue retry.
            console.error(`Unhandled ingress handler error for license ${activeLicense.id}, message ${message.type}:`, error);
            if (!policyState.inboundFence.isOpen()) return;
            if (!(await verifySocketOwnership(policyState))) return;
            const response = createRequestResponse(message, {
              ok: false,
              error: "internal_error",
            });
            if (response) ws.send(encodeOutboundFrame(policyState.controlPlane, JSON.stringify(response)));
            return;
          }
          if (!policyState.inboundFence.isOpen()) return;
          if (!(await verifySocketOwnership(policyState))) return;
          if (result.ok) {
            const antiCrackEnforced =
              (message.type === "blacklist" || message.type === "reportIntegrity")
              && typeof result.data === "object"
              && result.data !== null
              && "antiCrackEnforced" in result.data
              && result.data.antiCrackEnforced === true;
            const response = createRequestResponse(message, result);
            if (response) ws.send(encodeOutboundFrame(policyState.controlPlane, JSON.stringify(response)));
            if (antiCrackEnforced) {
              // The DB verdict is already committed. End the authenticated trust session as
              // defense in depth so a blacklisted resource cannot keep fetching fresh state.
              ws.close(1008, "anti_crack_violation");
            }
            return;
          }

          const response = createRequestResponse(message, result);
          if (response) ws.send(encodeOutboundFrame(policyState.controlPlane, JSON.stringify(response)));

          if (isTamperError(result.error)) {
            // Only codes backed by an unambiguous tamper signal belong here. Unsupported message
            // types are deliberately log-only because rolling deployments can briefly put a newer
            // resource in front of an older ingress image.
            if (!(await verifySocketOwnership(policyState))) return;
            await blacklistLicense(activeLicense.id, `ingress protocol violation: ${result.error}`);
            ws.close(1008, "anti_crack_violation");
            // Keep the socket registered until "close"; every teardown path shares one cleanup.
          } else {
            // e.g. "invalid_body" — most likely a version-skew zod mismatch, not tampering. Log
            // only, no blacklist; the existing error response above already told the caller.
            console.warn(`[anti-crack] license ${activeLicense.id}: non-tamper rejection (${result.error}) for ${message.type}`);
          }
        };

        const queued = messageQueue.then(() => handleMessage()).catch((err) => {
          console.error(`Unhandled error processing ingress message for license ${activeLicense.id}:`, err);
        });
        messageQueue = queued.finally(() => {
          releasePendingWork(pendingBudget, rawBytes);
        });
      });

      ws.on("close", (code: number, reason: Buffer) => {
        // The code and reason used to be dropped here, so a server that kept reconnecting could not
        // be told apart from one that went away. 1000/1001 are the peer leaving normally.
        const closeLine = describeSocketClose(license.id, code, reason, closeNote);
        if (code === 1000 || code === 1001) console.info(closeLine);
        else console.warn(closeLine);
        acceptingMessages = false;
        policyState.inboundFence.seal();
        clearInterval(sessionValidationTimer);
        if (policyState.ownershipRenewalTimer) {
          clearInterval(policyState.ownershipRenewalTimer);
          policyState.ownershipRenewalTimer = null;
        }
        // Session lives exactly as long as the socket — a new connection always needs a fresh
        // /auth + sessionToken. Clean disconnect also clears the live-players snapshot right
        // away instead of waiting out its TTL (handlePlayerState's safety net for the unclean
        // case — crash, network drop — where this handler never runs).
        // Only act if this socket is still the current one for the license: when a newer
        // connection superseded this one (see the cap above), the map already points at the new
        // ws, and clearing the shared live-players key here would blank the NEW connection's
        // snapshot for ~2s until its next playerState push.
        const wasCurrentLocalSocket = fivemSockets.get(license.id) === ws;
        if (wasCurrentLocalSocket) fivemSockets.delete(license.id);
        if (socketPolicyStates.get(license.id) === policyState) {
          socketPolicyStates.delete(license.id);
        }
        void releaseSocketOwnership(redis, policyState.ownership)
          .then(async (released) => {
            // A stale A->B socket close must never erase B's lease-derived shared state. Only the
            // generation that compare-and-deleted its own still-current lease performs cleanup.
            if (!released || !wasCurrentLocalSocket) return;
            await Promise.allSettled([
              redis.del(livePlayersKey(license.id)),
              clearPlayerScreenshots(license.id),
              closeOpenPlayerSessions(license.id, "INGRESS_DISCONNECTED"),
              db.serverInfo.updateMany({
                where: { licenseId: license.id },
                data: { isOnline: false, playerCount: 0 },
              }),
            ]);
          })
          .catch((error) => {
            console.error(`Failed to release socket ownership for ${license.id}`, error);
          });
      });
      });
      // createIngressWebSocketServer has no async verifyClient hook, so handleUpgrade either calls
      // back synchronously or has aborted. Never leave a freshly-acquired lease to expire by TTL.
      if (!ownershipTransferred) {
        await ownershipTransferGuard.abort();
        socket.destroy();
      }
    } catch (error) {
      await ownershipTransferGuard.abort();
      throw error;
    }
  });
  });
  return wss;
}
