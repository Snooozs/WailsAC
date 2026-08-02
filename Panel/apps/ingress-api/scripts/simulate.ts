// Simulates a FiveM client talking to the ingress-api: bare HTTP auth call (no license key, no
// signature — the server resolves the License purely from this script's own source IP) then a
// WebSocket session for heartbeat, player sync, bans across different detection types, and log
// lines across all severities. Useful for exercising the Panel dashboard with fresh, varied
// data without a real FiveM client.
//
// Requires apps/ingress-api's dev server running (npm run dev --workspace=@wails/ingress-api)
// AND some license's serverIp set to match wherever this script runs from — seed data already
// sets WAILS-DEV-3E8 to "::1" (loopback), which is what this script will show up as too.
//
// Usage: npm run simulate --workspace=@wails/ingress-api

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { WebSocket } from "ws";
import { db } from "@wails/database";
import { latestWailsVersion } from "@wails/types";
import {
  AUTH_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  canonicalAuthProofBytes,
} from "../src/auth-protocol.js";

const INGRESS_URL = process.env.INGRESS_URL ?? "http://localhost:3002";
const WS_URL = INGRESS_URL.replace(/^http/, "ws");

const DETECTION_TYPES = ["Teleport", "NoClip", "SpeedHack", "GiveWeapon", "SilentAim", "SpawnVehicle"];
const SEVERITIES = ["info", "warning", "detection", "critical"] as const;

function randomHex(length: number) {
  return Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

/** Sends one message and waits for its matching `<type>:ack` (or `error`) reply. */
function send(ws: WebSocket, type: string, payload?: unknown): Promise<unknown> {
  const requestId = `${randomHex(24)}-sim`;
  return new Promise((resolve, reject) => {
    const onMessage = (raw: Buffer) => {
      const message = JSON.parse(raw.toString());
      if (message.type === `${type}:ack`) {
        ws.off("message", onMessage);
        resolve(message.data);
      } else if (message.type === "error" && message.for === type) {
        ws.off("message", onMessage);
        reject(new Error(`${type} -> ${message.error}`));
      }
    };
    ws.on("message", onMessage);
    ws.send(JSON.stringify(payload === undefined
      ? { type, requestId }
      : { type, requestId, payload }));
  });
}

async function main() {
  const candidates = await db.license.findMany({ where: { serverIp: { in: ["::1", "127.0.0.1"] } } });
  if (candidates.length === 0) {
    console.warn(
      "No license has serverIp set to a loopback address — this script (also running from " +
        'loopback) won\'t match anything. Set one via the Panel\'s "Server-IP" card, or run ' +
        "`npm run db:seed` which sets WAILS-DEV-3E8 to \"::1\" for exactly this."
    );
  } else {
    console.log(`Expecting to auth as: ${candidates.map((l) => l.serverName).join(", ")}`);
  }

  const license = candidates[0];
  if (!license) throw new Error("missing_loopback_license");
  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { version: true },
  });
  const version = latestWailsVersion(releases)?.version ?? "0.1.0-sim";
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicDer = publicKey.export({ format: "der", type: "spki" });
  const publicKeyBase64 = publicDer.toString("base64");
  const keyId = createHash("sha256").update(publicDer).digest("hex");
  const bootId = randomHex(64);
  await db.license.update({
    where: { id: license.id },
    data: {
      installationPublicKey: publicKeyBase64,
      installationKeyId: keyId,
      installationEnrolledAt: new Date(),
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    },
  });
  const common = {
    version,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    bootId,
    keyId,
    publicKey: publicKeyBase64,
    serverName: "Wails simulator",
  };
  const challengeRes = await fetch(`${INGRESS_URL}/auth/challenge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(common),
  });
  const challengeBody = await challengeRes.json() as { challenge?: string; error?: string };
  if (!challengeRes.ok || !challengeBody.challenge) {
    throw new Error(`auth challenge -> ${challengeRes.status}: ${JSON.stringify(challengeBody)}`);
  }
  const proof = { ...common, challenge: challengeBody.challenge };
  const authRes = await fetch(`${INGRESS_URL}/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...proof,
      signature: sign(null, canonicalAuthProofBytes(proof), privateKey).toString("base64"),
    }),
  });
  const authBody = await authRes.json();
  if (!authRes.ok) throw new Error(`auth -> ${authRes.status}: ${JSON.stringify(authBody)}`);
  console.log("auth:", authBody);

  const ws = new WebSocket(`${WS_URL}/ws`, {
    headers: { Authorization: `Bearer ${authBody.sessionToken}` },
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  console.log("WebSocket connected.");

  await send(ws, "heartbeat", {
    isOnline: true,
    playerCount: 10 + Math.floor(Math.random() * 40),
    maxSlots: 64,
    version: "0.1.0-sim",
  });
  console.log("heartbeat: ok");

  const players = Array.from({ length: 3 }, (_, i) => ({
    playerLicense: `license:sim-${randomHex(16)}`,
    playerName: `SimPlayer${i}_${randomHex(3)}`,
    identifiers: [{ type: "STEAM" as const, value: `steam:${randomHex(15)}` }],
    playTimeMinutes: Math.floor(Math.random() * 500),
  }));
  await send(ws, "players", { players });
  console.log(`players: synced ${players.length}`);

  for (let i = 0; i < 5; i++) {
    const detectionType = DETECTION_TYPES[i % DETECTION_TYPES.length];
    const result = await send(ws, "ban", {
      playerLicense: `license:sim-ban-${randomHex(16)}`,
      playerName: `SimCheater${i}_${randomHex(3)}`,
      identifiers: [{ type: "STEAM", value: `steam:${randomHex(15)}` }],
      reason: `${detectionType} erkannt (Simulation)`,
      detectionType,
    });
    console.log(`ban ${i + 1}/5 (${detectionType}):`, result);
  }

  const logs = SEVERITIES.flatMap((severity) =>
    Array.from({ length: 2 }, (_, i) => ({
      severity,
      category: severity === "detection" ? "Detection" : "System",
      message: `Simulierter ${severity}-Log-Eintrag #${i + 1}`,
    }))
  );
  await send(ws, "logs", { logs });
  console.log(`logs: sent ${logs.length}`);

  // Live player-state loop: exercises the handlePlayerState -> Redis -> players:live pipeline
  // (used by the Players "Live" tab and the map) without needing a real FiveM client. Runs
  // until Ctrl+C so there's time to curl GET /licenses/:id/live-players, inspect the Redis key
  // with redis-cli, or watch a raw WS client — mirrors the real 2s broadcast interval.
  const STATUSES = ["ON_FOOT", "IN_VEHICLE", "SWIMMING", "DEAD"] as const;
  const livePlayers = Array.from({ length: 4 }, (_, i) => ({
    id: i + 1,
    license: `license:sim-live-${randomHex(16)}`,
    name: `LivePlayer${i}_${randomHex(3)}`,
    ping: 20 + Math.floor(Math.random() * 80),
    health: 100,
    armor: Math.floor(Math.random() * 100),
    heading: Math.random() * 360,
    position: { x: -200 + Math.random() * 400, y: -200 + Math.random() * 400, z: 30 },
    status: "ON_FOOT" as (typeof STATUSES)[number],
  }));

  console.log("Sending live player positions every 2s — press Ctrl+C to stop.");
  // eslint-disable-next-line no-constant-condition
  while (true) {
    for (const p of livePlayers) {
      p.position.x += -10 + Math.random() * 20;
      p.position.y += -10 + Math.random() * 20;
      p.heading = Math.random() * 360;
      p.ping = 20 + Math.floor(Math.random() * 80);
      p.status = STATUSES[Math.floor(Math.random() * STATUSES.length)];
      p.health = p.status === "DEAD" ? 0 : 100;
    }
    await send(ws, "playerState", { players: livePlayers });
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
