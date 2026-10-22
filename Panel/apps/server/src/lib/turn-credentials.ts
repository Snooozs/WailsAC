import { createHmac } from "node:crypto";

// Same fail-closed pattern as getInternalEvidenceToken (@wails/crypto): a hardcoded fallback
// secret shipped in the repo/obfuscated bundle would let anyone compute valid ephemeral TURN
// credentials themselves the moment ops forgets to set this in production, turning the
// self-hosted coturn relay into an open proxy. Dev keeps a convenience default; production returns
// null and callers must refuse to hand out credentials rather than sign with a public fallback.
const TURN_URL = process.env.TURN_URL ?? "turn:localhost:3478";
const TURN_CREDENTIAL_TTL_SECONDS = 3600;

function getTurnSecret(): string | null {
  if (process.env.TURN_SECRET) return process.env.TURN_SECRET;
  return process.env.NODE_ENV === "production" ? null : "wails_turn_dev_secret";
}

/**
 * coturn's standard `use-auth-secret` ephemeral-credential scheme: username is a Unix
 * expiry timestamp (optionally prefixed with an identifier), credential is
 * base64(HMAC-SHA1(secret, username)) — coturn derives the same HMAC itself to verify,
 * so no shared credential ever needs to be stored anywhere.
 */
export function generateTurnCredentials(): { iceServers: RTCIceServerLike[] } | null {
  const secret = getTurnSecret();
  if (!secret) return null;

  const username = `${Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SECONDS}:wails`;
  const credential = createHmac("sha1", secret).update(username).digest("base64");

  return {
    iceServers: [
      { urls: [TURN_URL.replace(/^turn:/, "stun:")] },
      { urls: turnUrls(), username, credential },
    ],
  };
}

/** UDP first, TCP as the second URL of the same server. A browser never falls back from UDP to TCP
 * by itself, and a network that drops UDP to the relay (measured 2026-10-22: no UDP answer from
 * port 3478 while TCP answered in 190 ms) left the viewer without any relay candidate. */
export function turnUrls(): string[] {
  if (/[?&]transport=/.test(TURN_URL)) return [TURN_URL];
  return [TURN_URL, `${TURN_URL}${TURN_URL.includes("?") ? "&" : "?"}transport=tcp`];
}

type RTCIceServerLike = { urls: string[]; username?: string; credential?: string };
