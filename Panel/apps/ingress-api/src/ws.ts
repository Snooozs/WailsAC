import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import Redis from "ioredis";
import { db, type License } from "@wails/database";
import { resolveCallerIp } from "./lib/client-ip.js";
import { normalizeIp } from "./lib/license-check.js";
import {
  ACTIVE_SESSION_TTL_SECONDS,
  activeSessionKey,
  pendingSessionKey,
  redeemedSessionKey,
  REDEEMED_SESSION_TTL_SECONDS,
} from "./routes/auth.js";
import {
  blacklistLicense,
  handleBan,
  handleBlacklist,
  handleGetBans,
  handleGetUpdate,
  handleHealthReport,
  handleHeartbeat,
  handleEvidenceChunk,
  handleEvidenceFinalize,
  handleEvidenceStart,
  handleLogs,
  handleNativeWatch,
  handlePlayers,
  handlePlayerState,
  handleReportIntegrity,
  handleWebrtcClientEvent,
  isTamperError,
  livePlayersKey,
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
const MAX_INGRESS_FRAME_BYTES = 16 * 1024 * 1024; // includes the six-file raw integrity report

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
  if (ws && ws.readyState === ws.OPEN) {
    try {
      ws.send(message);
    } catch (error) {
      console.error(`[ingress-ws] downstream send failed for license ${licenseId}`, error);
    }
  }
});

// `id`: an opaque per-message id the sender (ingress.js) generates and expects echoed back
// verbatim in the ack/error response, so it can match a response to the specific request that
// caused it instead of assuming responses arrive in the same order requests were sent. Optional
// for backward compatibility during a rolling deploy — an older Wails resource that doesn't send
// one just gets a response without one, which ingress.js's own FIFO-by-type fallback still handles.
type IncomingMessage = (
  | { type: "heartbeat"; payload: unknown }
  | { type: "healthReport"; payload: unknown }
  | { type: "players"; payload: unknown }
  | { type: "playerState"; payload: unknown }
  | { type: "ban"; payload: unknown }
  | { type: "logs"; payload: unknown }
  | { type: "blacklist"; payload: unknown }
  | { type: "webrtcClientEvent"; payload: unknown }
  | { type: "nativeWatch"; payload: unknown }
  | { type: "evidenceStart"; payload: unknown }
  | { type: "evidenceChunk"; payload: unknown }
  | { type: "evidenceFinalize"; payload: unknown }
  | { type: "getBans" }
  | { type: "getUpdate"; payload: unknown }
  | { type: "reportIntegrity"; payload: unknown }
) & { id?: number };

function isIncomingEnvelope(value: unknown): value is IncomingMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.type !== "string" || candidate.type.length < 1 || candidate.type.length > 64) return false;
  if (candidate.id !== undefined && (!Number.isSafeInteger(candidate.id) || (candidate.id as number) <= 0)) return false;
  return true;
}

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
    case "blacklist":
      return handleBlacklist(license, message.payload);
    case "webrtcClientEvent":
      return handleWebrtcClientEvent(license, message.payload);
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
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_INGRESS_FRAME_BYTES });
  wss.on("error", (error) => console.error("[ingress-ws] server error", error));

  server.on("upgrade", (req, socket, head) => {
    void (async () => {
    const url = new URL(req.url ?? "", "http://internal");
    if (url.pathname !== "/ws") return;

    const authorization = req.headers.authorization;
    const bearerToken = typeof authorization === "string" && authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : null;
    // Header is the current transport so reverse-proxy access logs do not persist credentials in
    // the URL. Query fallback only keeps already-deployed resources working during this rollout.
    const sessionToken = bearerToken ?? url.searchParams.get("sessionToken");
    if (!sessionToken || !/^[a-f0-9]{64}$/.test(sessionToken)) {
      socket.destroy();
      return;
    }

    // Consume + mark redeemed in one Redis operation. GET followed by DEL allowed two concurrent
    // upgrades to observe and redeem the same supposedly single-use token.
    const pendingLicenseId = await redis.eval(
      `local value = redis.call('GET', KEYS[1])
       if not value then return nil end
       redis.call('DEL', KEYS[1])
       redis.call('SET', KEYS[2], value, 'EX', ARGV[1])
       local pointer = ARGV[3] .. value
       if redis.call('GET', pointer) == ARGV[2] then redis.call('DEL', pointer) end
       return value`,
      2,
      pendingSessionKey(sessionToken),
      redeemedSessionKey(sessionToken),
      String(REDEEMED_SESSION_TTL_SECONDS),
      sessionToken,
      "ingress:pending-license-session:"
    ) as string | null;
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

    // The IP is the bootstrap credential by design, so prevent another process behind that same
    // address from silently replacing an already-live connection. The short TTL is refreshed by
    // normal socket traffic and self-heals after a process/network crash.
    const connectionId = randomUUID();
    const acquired = await redis.set(
      activeSessionKey(license.id),
      connectionId,
      "EX",
      ACTIVE_SESSION_TTL_SECONDS,
      "NX"
    );
    if (acquired !== "OK") {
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

      const sendJson = (value: unknown) => {
        if (ws.readyState !== ws.OPEN) return;
        try {
          ws.send(JSON.stringify(value));
        } catch (error) {
          console.error(`[ingress-ws] failed to send to license ${license.id}`, error);
        }
      };

      sendJson({
        type: "connected",
        serverName: license.serverName,
        configuration: license.configuration,
      });

      ws.on("message", (raw) => {
        void (async () => {
        await redis.eval(
          `if redis.call('GET', KEYS[1]) == ARGV[1] then
             return redis.call('EXPIRE', KEYS[1], ARGV[2])
           end
           return 0`,
          1,
          activeSessionKey(license.id),
          connectionId,
          String(ACTIVE_SESSION_TTL_SECONDS)
        );
        let decoded: unknown;
        try {
          decoded = JSON.parse(raw.toString());
        } catch {
          // Anti-Crack: this socket is already authenticated (license is trusted at this point),
          // so a frame that isn't even valid JSON isn't version skew — a legitimate client always
          // sends JSON.stringify output. Most likely a tampered/rewritten ingress client. Close
          // instead of just erroring so the (now-blacklisted) license can't keep the socket open.
          await blacklistLicense(license.id, "malformed JSON frame on authenticated ingress socket");
          sendJson({ type: "error", error: "invalid_json" });
          ws.close(1008, "anti_crack_violation");
          // Deleting here (rather than leaving it to the "close" handler below) means that
          // handler's own live-players redis cleanup is skipped for this disconnect — acceptable
          // since handlePlayerState's LIVE_PLAYERS_TTL_SECONDS (10s) is exactly the safety net for
          // this kind of non-clean teardown.
          if (fivemSockets.get(license.id) === ws) fivemSockets.delete(license.id);
          return;
        }

        if (!isIncomingEnvelope(decoded)) {
          await blacklistLicense(license.id, "invalid message envelope on authenticated ingress socket");
          sendJson({ type: "error", error: "invalid_envelope" });
          ws.close(1008, "anti_crack_violation");
          if (fivemSockets.get(license.id) === ws) fivemSockets.delete(license.id);
          return;
        }
        const message = decoded;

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
          console.error(`[ingress-ws] handler failed for ${message.type} on license ${license.id}`, error);
          sendJson({
            type: "error",
            error: "internal_error",
            for: message.type,
            ...(message.id !== undefined ? { id: message.id } : {}),
          });
          return;
        }
        if (result.ok) {
          sendJson({
            type: `${message.type}:ack`,
            ...(message.id !== undefined ? { id: message.id } : {}),
            ...(result.data ? { data: result.data } : {}),
          });
          return;
        }

        sendJson({
          type: "error",
          error: result.error,
          for: message.type,
          ...(message.id !== undefined ? { id: message.id } : {}),
        });

        if (isTamperError(result.error)) {
          // Only codes backed by an unambiguous tamper signal belong here. Unsupported message
          // types are deliberately log-only because rolling deployments can briefly put a newer
          // resource in front of an older ingress image.
          await blacklistLicense(license.id, `ingress protocol violation: ${result.error}`);
          ws.close(1008, "anti_crack_violation");
          // Deleting here (rather than leaving it to the "close" handler below) means that
          // handler's own live-players redis cleanup is skipped for this disconnect — acceptable
          // since handlePlayerState's LIVE_PLAYERS_TTL_SECONDS (10s) is exactly the safety net for
          // this kind of non-clean teardown.
          if (fivemSockets.get(license.id) === ws) fivemSockets.delete(license.id);
        } else {
          // e.g. "invalid_body" — most likely a version-skew zod mismatch, not tampering. Log
          // only, no blacklist; the existing error response above already told the caller.
          console.warn(`[anti-crack] license ${license.id}: non-tamper rejection (${result.error}) for ${message.type}`);
        }
        })().catch((error) => {
          console.error(`[ingress-ws] frame processing failed for license ${license.id}`, error);
          ws.close(1011, "internal_error");
        });
      });

      ws.on("error", (error) => {
        // `ws` emits protocol/maxPayload/network failures as EventEmitter errors. Always consume
        // them so one malformed or oversized frame cannot become an uncaught process exception.
        console.warn(`[ingress-ws] socket error for license ${license.id}: ${error.message}`);
      });

      ws.on("close", () => {
        redis.eval(
          `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
           return 0`,
          1,
          activeSessionKey(license.id),
          connectionId
        ).catch((err) => console.error("Failed to release active ingress session", err));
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
      });
    });
    })().catch((error) => {
      console.error("[ingress-ws] upgrade failed", error);
      socket.destroy();
    });
  });
}
