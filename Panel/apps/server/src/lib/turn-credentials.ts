import { createHmac } from "node:crypto";

const TURN_SECRET = process.env.TURN_SECRET ?? "wails_turn_dev_secret";
const TURN_URL = process.env.TURN_URL ?? "turn:localhost:3478";
const TURN_CREDENTIAL_TTL_SECONDS = 3600;

/**
 * coturn's standard `use-auth-secret` ephemeral-credential scheme: username is a Unix
 * expiry timestamp (optionally prefixed with an identifier), credential is
 * base64(HMAC-SHA1(secret, username)) — coturn derives the same HMAC itself to verify,
 * so no shared credential ever needs to be stored anywhere.
 */
export function generateTurnCredentials(): { iceServers: RTCIceServerLike[] } {
  const username = `${Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SECONDS}:wails`;
  const credential = createHmac("sha1", TURN_SECRET).update(username).digest("base64");

  return {
    iceServers: [
      { urls: [TURN_URL.replace(/^turn:/, "stun:")] },
      { urls: [TURN_URL], username, credential },
    ],
  };
}

type RTCIceServerLike = { urls: string[]; username?: string; credential?: string };
