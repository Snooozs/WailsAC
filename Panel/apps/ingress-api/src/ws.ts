import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import Redis from "ioredis";
import { db, type License } from "@wails/database";
import { toRuntimeLicenseSettings } from "@wails/types";
import { resolveCallerIp } from "./lib/client-ip.js";
import { normalizeIp } from "./lib/license-check.js";
import { pendingSessionKey, redeemedSessionKey, REDEEMED_SESSION_TTL_SECONDS } from "./routes/auth.js";
import {
  blacklistLicense,
  closeOpenPlayerSessions,
  handleBan,
  handleBlacklist,
  handleGetBans,
  handleGetUpdate,
  handleHealthReport,
  handleHeartbeat,
  handleDevLogs,
  handleEvidenceChunk,
  handleEvidenceFinalize,
  handleEvidenceStart,
  handleHeartbeatWebrtcProbeRequest,
  handleLogs,
  handleNativeWatch,
  handlePlayers,
  handlePlayerState,
  handleReportIntegrity,
  handleWebrtcClientEvent,
  isTamperError,
  livePlayersKey,
  setGameplayProofEnabled,
  type HandlerResult,
} from "./handlers.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);
const downstreamSubscriber = new Redis(REDIS_URL);

const DOWNSTREAM_PREFIX = "license:";
const DOWNSTREAM_SUFFIX = ":downstream";

// Per-socket message rate limit (applied in the ws.on("message") handler). Even an authenticated,
// IP-pinned licensed server must not be able to flood the ingress — a compromised one could hammer
// the DB/CPU otherwise. Generous cap: normal traffic is playerState ~every 2s + heartbeat 15s +
// health 60s + occasional ban/webrtc bursts, all well under 30/s. Excess is dropped (not
// blacklisted — dropping caps load without killing a bursty-but-legit connection).
const MSG_RATE_BURST = 300; // messages
const MSG_RATE_WINDOW_MS = 10000; // per 10s window → 30/s sustained

// Evidence chunk uploads get their OWN, separate, more generous budget — a max-size capture
// (8MB / 4KB chunks, see Wails/web/ui.js's EVIDENCE_UPLOAD_CHUNK_BYTES) is ~2048 evidenceChunk
// messages sent back-to-back, which would blow through the shared MSG_RATE_BURST above (and,
// while it lasted, starve heartbeat/playerState/ban traffic sharing the same socket). Reviewed
// 2026-07-17: this was previously counted against the shared bucket, silently corrupting captures
// over ~300 chunks (a dropped chunk desyncs ingress-api's sequential chunkIndex bookkeeping in
// handleEvidenceChunk). Reviewed again 2026-07-18: chunk size shrank from 18KB to 4KB (fixing
// every capture overflowing FXServer's reliable-event size and kicking the player before any
// upload happened), which raises the chunk count for the same max clip size - burst raised to
// match; must stay in lockstep with server.lua's own `evidence` RATE_LIMITS entry.
const EVIDENCE_RATE_BURST = 2200;
const EVIDENCE_RATE_WINDOW_MS = 10000;
const EVIDENCE_MESSAGE_TYPES = new Set(["evidenceStart", "evidenceChunk", "evidenceFinalize"]);
const ALLOWED_DOWNSTREAM_TYPES = new Set([
  "session:invalidate",
  "configuration:update",
  "webrtc:start_stream_request",
  "webrtc:offer",
  "webrtc:ice_candidate_remote",
  "webrtc:stop_stream",
  "player:ban",
  "player:watchNatives",
  "console:execute",
]);

/** Currently-connected FiveM sockets, keyed by license id — lets a downstream event (browser ->
 *  FiveM, e.g. a WebRTC offer) reach the one open connection for that license. Populated on
 *  successful connect below, cleared on close. */
const fivemSockets = new Map<string, import("ws").WebSocket>();

downstreamSubscriber.psubscribe(`${DOWNSTREAM_PREFIX}*${DOWNSTREAM_SUFFIX}`).catch((err) => {
  console.error("Failed to subscribe to downstream channels", err);
});

downstreamSubscriber.on("pmessage", (_pattern, channel, message) => {
  if (!channel.startsWith(DOWNSTREAM_PREFIX) || !channel.endsWith(DOWNSTREAM_SUFFIX)) return;
  const licenseId = channel.slice(DOWNSTREAM_PREFIX.length, -DOWNSTREAM_SUFFIX.length);
  const ws = fivemSockets.get(licenseId);

  // session:invalidate is handled here, not forwarded to the FiveM client - there's no Lua-side
  // handler for it and none is needed: the whole point is that this socket was authenticated
  // against a License row (serverIp/isBanned) that a Panel action just changed. The session was
  // never re-checked against the DB after the WS upgrade (see the comment above license.serverIp
  // in the upgrade handler below), so without this, an already-open connection from an old/now-
  // unpinned or newly-banned IP would just keep running under its stale in-memory license snapshot
  // until it happened to disconnect on its own.
  let parsed: { type?: string } | null = null;
  try {
    parsed = JSON.parse(message);
  } catch {
    return;
  }
  if (!parsed || typeof parsed.type !== "string" || !ALLOWED_DOWNSTREAM_TYPES.has(parsed.type)) return;
  if (parsed.type === "configuration:update") {
    const enabled = (parsed as { gameplayProofEnabled?: unknown }).gameplayProofEnabled;
    if (typeof enabled === "boolean") setGameplayProofEnabled(licenseId, enabled);
  }
  if (!ws) return;
  if (parsed?.type === "session:invalidate") {
    if (ws.readyState === ws.OPEN) ws.close(1000, "license_updated");
    fivemSockets.delete(licenseId);
    return;
  }

  if (ws.readyState === ws.OPEN) ws.send(message);
});

type IncomingMessage = {
  requestId?: string;
} & (
  | { type: "heartbeat"; payload: unknown }
  | { type: "healthReport"; payload: unknown }
  | { type: "players"; payload: unknown }
  | { type: "playerState"; payload: unknown }
  | { type: "ban"; payload: unknown }
  | { type: "logs"; payload: unknown }
  | { type: "devLogs"; payload: unknown }
  | { type: "blacklist"; payload: unknown }
  | { type: "webrtcClientEvent"; payload: unknown }
  | { type: "webrtcLivenessProbeRequest"; payload: unknown }
  | { type: "nativeWatch"; payload: unknown }
  | { type: "evidenceStart"; payload: unknown }
  | { type: "evidenceChunk"; payload: unknown }
  | { type: "evidenceFinalize"; payload: unknown }
  | { type: "getBans" }
  | { type: "getUpdate"; payload: unknown }
  | { type: "reportIntegrity"; payload: unknown }
);

async function routeMessage(license: License, message: IncomingMessage): Promise<HandlerResult> {
  switch (message.type) {
    case "heartbeat":
      return handleHeartbeat(license, message.payload);
    case "healthReport":
      return handleHealthReport(license, message.payload);
    case "players":
      return handlePlayers(license, message.payload);
    case "playerState":
      return handlePlayerState(license, message.payload);
    case "ban":
      return handleBan(license, message.payload);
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
    case "getBans":
      return handleGetBans(license);
    case "getUpdate":
      return handleGetUpdate(license, message.payload);
    case "reportIntegrity":
      return handleReportIntegrity(license, message.payload);
    default:
      return { ok: false, error: "unknown_message_type" };
  }
}

/**
 * The ingress-api's session layer: a FiveM server calls POST /auth (IP-pinned, no signature)
 * to get a one-time sessionToken, then must open this WebSocket within 5 minutes using it. Once
 * connected, the token is consumed — the socket itself is the credential for its whole
 * lifetime, no further signing needed per message. Closing the socket ends the session; the
 * FiveM client must re-auth to get a fresh token for a new connection (see Root-CLAUDE.md).
 */
export function attachIngressWebSocket(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "", "http://internal");
    if (url.pathname !== "/ws") return;

    const sessionToken = url.searchParams.get("sessionToken");
    if (!sessionToken) {
      socket.destroy();
      return;
    }

    const pendingLicenseId = await redis.get(pendingSessionKey(sessionToken));
    if (!pendingLicenseId) {
      // Anti-Crack: a token that's merely unknown/expired (never issued, or issued but never
      // redeemed, past its 5-minute TTL) is indistinguishable from one that WAS valid and got
      // redeemed already — unless it shows up under redeemedSessionKey, written the moment a
      // valid token gets consumed below. A hit there means this exact single-use token is being
      // presented a second time: a replay, not an honest race or a stale token, so blacklist the
      // license it was issued for.
      const replayedLicenseId = await redis.get(redeemedSessionKey(sessionToken));
      if (replayedLicenseId) {
        await blacklistLicense(replayedLicenseId, "session token replay (single-use token reused)");
      }
      socket.destroy();
      return;
    }

    // Token is single-use: whether the upgrade succeeds or not from here, it's spent. Recorded
    // under redeemedSessionKey (see above) so a later reuse of this same token within the window
    // is detectable as a replay instead of looking like a plain unknown/expired token.
    await redis.del(pendingSessionKey(sessionToken));
    await redis.set(redeemedSessionKey(sessionToken), pendingLicenseId, "EX", REDEEMED_SESSION_TTL_SECONDS);

    const license = await db.license.findUnique({ where: { id: pendingLicenseId } });
    // Raw upgrade requests bypass Express, so req.socket.remoteAddress is Caddy's Docker gateway
    // (172.28.0.1) in production. Resolve the trusted forwarded chain exactly like /auth does;
    // comparing the gateway to the pinned public IP would falsely blacklist every valid license.
    const callerIp = resolveCallerIp(req);
    const licenseIp = license?.serverIp ? normalizeIp(license.serverIp) : null;

    if (!license || license.isBanned) {
      socket.destroy();
      return;
    }

    if (licenseIp !== callerIp) {
      // Anti-Crack: a *valid, freshly-redeemed* token being presented from an IP that isn't the
      // license's pinned serverIp means either the token leaked to a second host, or the FXServer
      // itself changed IP without the Panel being updated (the false-positive risk this is
      // weighed against) — normalizeIp() (lib/license-check.ts) already collapses the
      // "::ffff:"-prefixed dual-stack form and the two loopback spellings before this comparison,
      // which covers the common false-positive source; a genuine IP change (e.g. DHCP lease
      // renewal, host migration) still blacklists, requiring the customer to re-pin serverIp in
      // the Panel and have the license's isBanned manually cleared afterward.
      await blacklistLicense(
        license.id,
        `session token used from a non-pinned IP (issued for ${licenseIp}, WS from ${callerIp})`
      );
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      // Cap concurrent sockets per license at 1, newest wins — a stale connection (network drop
      // the other side never saw, or a reconnect that raced this one) shouldn't get to sit open
      // forever alongside the new one. The old socket's own "close" handler below is a no-op
      // here since fivemSockets already points at the new ws by the time it fires.
      const existing = fivemSockets.get(license.id);
      if (existing && existing.readyState === existing.OPEN) {
        existing.close(1000, "superseded_by_new_connection");
      }

      fivemSockets.set(license.id, ws);

      // Per-socket message-rate buckets (see MSG_RATE_*/EVIDENCE_RATE_* above). Each refills to
      // full once its own window elapses. Evidence messages draw from their own bucket so a
      // capture upload can never starve (or be starved by) routine heartbeat/playerState/ban
      // traffic sharing this same socket.
      let msgTokens = MSG_RATE_BURST;
      let msgLastRefill = Date.now();
      let evidenceTokens = EVIDENCE_RATE_BURST;
      let evidenceLastRefill = Date.now();

      ws.send(
        JSON.stringify({
          type: "connected",
          serverName: license.serverName,
          configuration: license.configuration,
          runtimeSettings: toRuntimeLicenseSettings(license.settings),
          gameplayProofEnabled: license.gameplayProofEnabled,
        })
      );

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
      let messageQueue: Promise<void> = Promise.resolve();

      ws.on("message", (raw) => {
        const handleMessage = async (): Promise<void> => {
          let message: IncomingMessage;
          try {
            message = JSON.parse(raw.toString());
          } catch {
            // Anti-Crack: this socket is already authenticated (license is trusted at this point),
            // so a frame that isn't even valid JSON isn't version skew — a legitimate client always
            // sends JSON.stringify output. Most likely a tampered/rewritten ingress client. Close
            // instead of just erroring so the (now-blacklisted) license can't keep the socket open.
            await blacklistLicense(license.id, "malformed JSON frame on authenticated ingress socket");
            ws.send(JSON.stringify({ type: "error", error: "invalid_json" }));
            ws.close(1008, "anti_crack_violation");
            // Keep the socket registered until "close" so the shared teardown below clears
            // presence, the live-player snapshot, and open sessions for this path as well.
            return;
          }

          if (
            message.requestId !== undefined
            && (
              typeof message.requestId !== "string"
              || message.requestId.length < 26
              || message.requestId.length > 80
              || !/^[a-f0-9]{24}-[a-z0-9]+$/.test(message.requestId)
            )
          ) {
            ws.send(JSON.stringify({ type: "error", error: "invalid_request_id", for: message.type }));
            return;
          }

          // Evidence messages draw from their own dedicated bucket (see EVIDENCE_RATE_* above);
          // everything else uses the shared per-socket bucket, unchanged.
          const now = Date.now();
          if (EVIDENCE_MESSAGE_TYPES.has(message.type)) {
            if (now - evidenceLastRefill >= EVIDENCE_RATE_WINDOW_MS) {
              evidenceTokens = EVIDENCE_RATE_BURST;
              evidenceLastRefill = now;
            }
            if (evidenceTokens <= 0) return; // over the rate limit — drop without processing
            evidenceTokens -= 1;
          } else {
            if (now - msgLastRefill >= MSG_RATE_WINDOW_MS) {
              msgTokens = MSG_RATE_BURST;
              msgLastRefill = now;
            }
            if (msgTokens <= 0) return; // over the rate limit — drop without processing
            msgTokens -= 1;
          }

          let result: HandlerResult;
          try {
            result = await routeMessage(license, message);
          } catch (error) {
            // A database/network failure must still settle the FiveM request. Leaving it to the
            // outer queue catch only logs the exception and makes the caller wait for its timeout,
            // which previously misclassified a rejected ban as an offline queue retry.
            console.error(`Unhandled ingress handler error for license ${license.id}, message ${message.type}:`, error);
            ws.send(JSON.stringify({
              type: "error",
              error: "internal_error",
              for: message.type,
              ...(message.requestId ? { requestId: message.requestId } : {}),
            }));
            return;
          }
          if (result.ok) {
            ws.send(JSON.stringify({
              type: `${message.type}:ack`,
              ...(message.requestId ? { requestId: message.requestId } : {}),
              ...(result.data ? { data: result.data } : {}),
            }));
            return;
          }

          ws.send(JSON.stringify({
            type: "error",
            error: result.error,
            for: message.type,
            ...(message.requestId ? { requestId: message.requestId } : {}),
          }));

          if (isTamperError(result.error)) {
            // Only codes backed by an unambiguous tamper signal belong here. Unsupported message
            // types are deliberately log-only because rolling deployments can briefly put a newer
            // resource in front of an older ingress image.
            await blacklistLicense(license.id, `ingress protocol violation: ${result.error}`);
            ws.close(1008, "anti_crack_violation");
            // Keep the socket registered until "close"; every teardown path shares one cleanup.
          } else {
            // e.g. "invalid_body" — most likely a version-skew zod mismatch, not tampering. Log
            // only, no blacklist; the existing error response above already told the caller.
            console.warn(`[anti-crack] license ${license.id}: non-tamper rejection (${result.error}) for ${message.type}`);
          }
        };

        messageQueue = messageQueue.then(() => handleMessage()).catch((err) => {
          console.error(`Unhandled error processing ingress message for license ${license.id}:`, err);
        });
      });

      ws.on("close", () => {
        // Session lives exactly as long as the socket — a new connection always needs a fresh
        // /auth + sessionToken. Clean disconnect also clears the live-players snapshot right
        // away instead of waiting out its TTL (handlePlayerState's safety net for the unclean
        // case — crash, network drop — where this handler never runs).
        // Only act if this socket is still the current one for the license: when a newer
        // connection superseded this one (see the cap above), the map already points at the new
        // ws, and clearing the shared live-players key here would blank the NEW connection's
        // snapshot for ~2s until its next playerState push.
        if (fivemSockets.get(license.id) !== ws) return;
        fivemSockets.delete(license.id);
        redis.del(livePlayersKey(license.id)).catch((err) => {
          console.error("Failed to clear live-players snapshot on disconnect", err);
        });
        closeOpenPlayerSessions(license.id, "INGRESS_DISCONNECTED").catch((err) => {
          console.error("Failed to close player sessions on disconnect", err);
        });
        db.serverInfo.updateMany({
          where: { licenseId: license.id },
          data: { isOnline: false, playerCount: 0 },
        }).catch((err) => {
          console.error("Failed to mark server offline on disconnect", err);
        });
      });
    });
  });
}
