#!/usr/bin/env node
// ingress.js bench: loads the real Wails/stuff/server/ingress.js (same sandbox as
// test-control-plane-crypto.mjs, with FXServer's exports/onNet/emitNet captured) and times what it
// does for authentication and for the player transport, per call, in V8:
//
//   per resource boot    control-plane key exchange (X25519 + Ed25519 verify + ECDH + HKDF), the
//                        encrypted /auth request and response, the WebSocket key derivation
//   per join             wailsTransportCreateSession (CSPRNG, 2x HKDF, 320 heartbeat keys) and
//                        wailsHeartbeatKeyBatch (its hex JSON)
//   per player, ongoing  C2S frame open (the onNet lane handler: JSON, replay window, AES-GCM,
//                        the emit to server.lua), S2C frame seal (wailsTransportSendControl),
//                        heartbeat key refill
//   per Panel message    control-plane WebSocket seal/open, at the payload sizes the server sends
//                        (heartbeat, a live-state sync of N players)
//
// It then multiplies the per-call times with per-second rates for N players. The rates are the
// cadences bench:server measures (BENCH_COUNTS=1) and are printed next to the result, so a change
// of cadence shows up as a change of input, not hidden in the output.
//
// What it is not: FXServer's V8 (a different V8 version, no FXServer scripting runtime, no
// Lua<->JS marshalling of export arguments - that is host cost on top), no network, no Panel.
// Times are wall-clock medians of repeated batches on this machine; use them to compare revisions
// or to see which part dominates, not as resmon values.
//
//   npm run bench:ingress                     2048 players
//   npm run bench:ingress -- --players 64
//   npm run bench:ingress -- --compare HEAD~1 same, plus ingress.js of another revision
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, sign as edSign, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
// FXServer runs ingress.js on Node 22 (fxmanifest node_version '22'); other majors time a different
// V8 and crypto binding (Node 24 even rejects a Buffer key in createCipheriv the way it is passed here).
if (process.versions.node.split(".")[0] !== "22") {
  console.warn(`warning: Node ${process.versions.node}; FXServer runs ingress.js on Node 22, measure with that`);
}
const players = Number(option("--players", "2048"));
const compareRev = option("--compare", null);

// Cadences per player and second (server.lua/client.lua constants, as bench:server counts them for
// an admitted player): live_state 1/s, runtime parity goes straight to Lua, heartbeat every 5s and
// a 320-key refill every 320 heartbeats; S2C control frames are rare once admitted.
const RATES = {
  c2sLiveState: 1.0,
  s2cControl: Number(process.env.BENCH_S2C_RATE || "0.05"),
  keyRefill: 1 / (320 * 5),
  // Per server, not per player; measured with bench:server (BENCH_COUNTS=1): wailsHeartbeat 0.05/s,
  // wailsSyncLiveState 0.20/s (one message carrying every player).
  panelHeartbeat: 0.05,
  panelLiveStateSync: 0.2,
};

const signing = generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function load(source) {
  const patched = source.replace(
    /const CONTROL_PLANE_SIGNING_PUBLIC_KEY = `[\s\S]*?`;/,
    `const CONTROL_PLANE_SIGNING_PUBLIC_KEY = \`${signing.publicKey.trim()}\`;`,
  );
  const exportsMap = new Map();
  const net = new Map();
  const sink = { emitted: 0, emittedNet: 0 };
  const global = {
    WebSocket: function BenchWebSocket() {},
    GetConvar: (_name, fallback) => fallback,
    GetCurrentResourceName: () => "Wails",
    GetInvokingResource: () => "Wails",
    source: 0,
  };
  const module = { exports: {} };
  const before = new Set([...process.listeners("unhandledRejection"), ...process.listeners("uncaughtException")]);
  new Function("require", "module", "exports", "global", "onNet", "emit", "emitNet", patched)(
    require, module, (name, fn) => exportsMap.set(name, fn), global,
    (name, fn) => net.set(name, fn), () => { sink.emitted += 1; }, () => { sink.emittedNet += 1; },
  );
  for (const kind of ["unhandledRejection", "uncaughtException"]) {
    for (const l of process.listeners(kind)) if (!before.has(l)) process.removeListener(kind, l);
  }
  module.exports.setIntegrityVerifiedForTests();
  return { api: module.exports, exportsMap, net, global, sink };
}

// Median ns per call over `batches` batches of `n` calls.
function time(fn, n, batches = 7) {
  for (let i = 0; i < Math.min(n, 50); i += 1) fn(i);
  const samples = [];
  let k = 0;
  for (let b = 0; b < batches; b += 1) {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i += 1) fn(k++);
    samples.push(Number(process.hrtime.bigint() - t0) / n);
  }
  samples.sort((a, c) => a - c);
  return samples[samples.length >> 1];
}

// ---- the Panel side, as test-control-plane-crypto.mjs simulates it ----
function serverExchange(request) {
  const serverKeyPair = generateKeyPairSync("x25519");
  const unsigned = {
    version: 1, protocolVersion: request.protocolVersion, exchangeId: randomBytes(24).toString("hex"),
    requestId: request.requestId, clientPublicKey: request.clientPublicKey,
    serverPublicKey: serverKeyPair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    salt: randomBytes(32).toString("base64"), expiresInSeconds: 45,
  };
  const canonical = Buffer.from(JSON.stringify({ purpose: "wails-control-plane-key-exchange-v1", ...unsigned }), "utf8");
  const signature = edSign(null, canonical, createPrivateKey(signing.privateKey)).toString("base64");
  const shared = diffieHellman({ privateKey: serverKeyPair.privateKey,
    publicKey: createPublicKey({ key: Buffer.from(request.clientPublicKey, "base64"), format: "der", type: "spki" }) });
  const masterKey = Buffer.from(hkdfSync("sha256", shared, createHash("sha256").update(canonical).digest(),
    Buffer.from("wails-control-plane-master-v1", "utf8"), 32));
  return { response: { ...unsigned, signature }, masterKey };
}
function serverKey(masterKey, purpose, n = 32) {
  return Buffer.from(hkdfSync("sha256", masterKey, Buffer.alloc(0), Buffer.from(`wails-control-plane-v1:${purpose}`, "utf8"), n));
}
function serverSealAuthResponse(masterKey, exchangeId, body) {
  const key = serverKey(masterKey, "http:response");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(JSON.stringify({ purpose: "wails-control-plane-http-v1", direction: "response", exchangeId }), "utf8"));
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify({ status: 200, body }), "utf8")), cipher.final(), cipher.getAuthTag()]);
  return { version: 1, exchangeId, nonce: nonce.toString("base64"), ciphertext: ct.toString("base64") };
}

// ---- the client NUI side of the player transport (what ui.js does in WebCrypto) ----
function clientSealer(config) {
  const secret = Buffer.from(config.secretBase64, "base64");
  const key = Buffer.from(hkdfSync("sha256", secret, Buffer.from(config.sessionId, "hex"),
    Buffer.from("wails-transport-v2:c2s", "utf8"), 32));
  const prefix = Buffer.from(config.c2sIvPrefixBase64, "base64");
  let sequence = BigInt(config.c2sStartSequence);
  return (kind, body, lane) => {
    const iv = Buffer.alloc(12);
    prefix.copy(iv, 0);
    iv.writeBigUInt64BE(sequence, 4);
    const aad = Buffer.from(`2|${config.sessionId}|${config.epoch}|${sequence}|${lane}`, "utf8");
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    const pt = Buffer.from(JSON.stringify({ t: kind, b: body, p: "x".repeat(Math.max(0, 384 - 40 - JSON.stringify(body).length)) }), "utf8");
    const ct = Buffer.concat([cipher.update(pt), cipher.final(), cipher.getAuthTag()]);
    const frame = JSON.stringify({ v: 2, sid: config.sessionId, e: config.epoch, q: sequence.toString(), l: lane,
      i: iv.toString("base64"), c: ct.toString("base64") });
    sequence += 1n;
    return frame;
  };
}

const liveStateBody = {
  luaCounter: "1234", fps: 60, speed: 1.4, weapon: "2725352035", ammo: 0, health: 200, vehicle: false,
  position: { x: 215.32, y: -810.11, z: 30.0 }, camRot: { x: -8.0, z: 172.4, scriptCam: false },
  skip: { cutscene: false, playerSwitch: false, spectator: false, dead: false, inVehicle: false,
    swimming: false, attached: false, model: 1885233650 },
  extraIdentifiers: [{ type: "HWID", value: "fid:" + "a".repeat(64) }],
};
// One player in server.lua's live-state sync to the Panel (readPlayerState); the bench sends N.
const syncedPlayer = {
  serverId: 1, playerLicense: "license:" + "b".repeat(40), connectionEpoch: 3, resourceBootId: "c".repeat(64),
  name: "Bench player", ping: 42, health: 200, armor: 0, status: "ON_FOOT", speed: 1.4, heading: 172.4,
  position: { x: 215.32, y: -810.11, z: 30.0 }, weapon: "WEAPON_UNARMED", vehicle: null,
};

function measure(source, label) {
  const { api, exportsMap, net, global, sink } = load(source);
  const out = {};

  // per resource boot
  const cp = api.controlPlane;
  out.bootHandshake = time(() => {
    const clientKeyPair = generateKeyPairSync("x25519");
    const requestId = randomBytes(16).toString("hex");
    const clientPublicKey = cp.controlPlaneExportPublicKey(clientKeyPair.publicKey);
    const { response } = serverExchange({ protocolVersion: 5, requestId, clientPublicKey });
    const exchange = cp.verifyControlPlaneKeyExchangeResponse(clientKeyPair, 5, requestId, clientPublicKey, response);
    cp.controlPlaneEncryptAuthRequest(exchange.masterKey, exchange.exchangeId, { version: "0.4.30", protocolVersion: 5 });
    cp.controlPlaneDeriveWebSocketState(exchange.masterKey);
  }, 40, 5);
  // the Panel half of that, to subtract: it does not run on the game server
  out.bootPanelSide = time(() => {
    const clientKeyPair = generateKeyPairSync("x25519");
    serverExchange({ protocolVersion: 5, requestId: "0".repeat(32),
      clientPublicKey: cp.controlPlaneExportPublicKey(clientKeyPair.publicKey) });
  }, 40, 5);
  {
    const clientKeyPair = generateKeyPairSync("x25519");
    const requestId = randomBytes(16).toString("hex");
    const clientPublicKey = cp.controlPlaneExportPublicKey(clientKeyPair.publicKey);
    const { response } = serverExchange({ protocolVersion: 5, requestId, clientPublicKey });
    const exchange = cp.verifyControlPlaneKeyExchangeResponse(clientKeyPair, 5, requestId, clientPublicKey, response);
    const envelope = serverSealAuthResponse(exchange.masterKey, exchange.exchangeId, { sessionToken: "a".repeat(64) });
    out.bootAuthResponse = time(() => cp.controlPlaneDecryptAuthResponse(exchange.masterKey, exchange.exchangeId, envelope), 500);

    // control-plane WebSocket frames
    const ws = cp.controlPlaneDeriveWebSocketState(exchange.masterKey);
    const heartbeatMessage = JSON.stringify({ type: "heartbeat", requestId: "r-1", payload: { isOnline: true, playerCount: players, maxSlots: 2048, version: "0.4.30" } });
    out.wsSealHeartbeat = time(() => cp.controlPlaneSealFrame(ws, heartbeatMessage), 2000);
    const syncPlayers = Array.from({ length: players }, (_, i) => ({ ...syncedPlayer, serverId: i + 1 }));
    const playersJson = JSON.stringify(syncPlayers);
    out.syncBytes = playersJson.length;
    // wailsSyncLiveState: JSON.parse of server.lua's string, send()'s JSON.stringify, then the seal
    out.wsSyncLiveState = time(() => {
      const serialized = JSON.stringify({ type: "playerState", requestId: "r-2", payload: { players: JSON.parse(playersJson) } });
      cp.controlPlaneSealFrame(ws, serialized);
    }, Math.max(3, Math.floor(20000 / players)));
    const s2c = { s2cKey: ws.c2sKey, s2cNoncePrefix: ws.c2sNoncePrefix, receiveSequence: 0 };
    const opened = [];
    for (let i = 0; i < 2000; i += 1) opened.push(cp.controlPlaneSealFrame({ ...ws, sendSequence: i }, '{"type":"heartbeat:ack","requestId":"r-1","data":{"ok":true}}'));
    out.wsOpenAck = time((i) => { s2c.receiveSequence = i % 2000; cp.controlPlaneOpenFrame(s2c, opened[i % 2000]); }, 2000);
  }

  // per join
  const createSession = exportsMap.get("wailsTransportCreateSession");
  const keyBatch = exportsMap.get("wailsHeartbeatKeyBatch");
  const destroy = exportsMap.get("wailsTransportDestroySession");
  let joinSrc = 100000;
  out.joinCreateSession = time(() => {
    joinSrc += 1;
    createSession(joinSrc);
    destroy(joinSrc);
  }, 300);
  out.joinKeyBatch = time(() => keyBatch(1), 300);
  createSession(1);

  // per player, ongoing: the onNet lane handler for a live_state frame. live_state has a burst of
  // 20 per 10s and session, so the frames come from 250 players with 16 each, like a real server.
  const frames = [];
  let lane = null;
  for (let src = 10; src < 260; src += 1) {
    const config = JSON.parse(createSession(src));
    lane = lane || net.get(config.c2sLanes[0]);
    const seal = clientSealer(config);
    for (let i = 0; i < 16; i += 1) frames.push([src, seal("live_state", liveStateBody, 0)]);
  }
  let fi = 0;
  const emittedBefore = sink.emitted;
  out.c2sLiveState = time(() => {
    const [src, frame] = frames[fi++];
    global.source = src;
    lane(frame);
  }, 500, 7);
  if (sink.emitted - emittedBefore !== fi) throw new Error(`${label}: C2S frames were rejected (${sink.emitted - emittedBefore} of ${fi} emitted)`);
  const sendControl = exportsMap.get("wailsTransportSendControl");
  const controlBody = JSON.stringify({ phase: "admitted", admitted: true, message: "Done, Have Fun!" });
  out.s2cControl = time(() => { if (!sendControl(10, "session_gate", controlBody, 1)) throw new Error(`${label}: S2C frame refused`); }, 2000);
  const refill = exportsMap.get("wailsHeartbeatKeyRefill");
  out.keyRefill = time(() => { if (!refill(10)) throw new Error(`${label}: refill refused`); }, 300);
  return out;
}

function report(r, label) {
  const us = (ns) => (ns / 1000).toFixed(1);
  const perJoin = r.joinCreateSession + 2 * r.joinKeyBatch;
  const perPlayerSecond = RATES.c2sLiveState * r.c2sLiveState + RATES.s2cControl * r.s2cControl + RATES.keyRefill * r.keyRefill;
  const perServerSecond = RATES.panelHeartbeat * (r.wsSealHeartbeat + r.wsOpenAck)
    + RATES.panelLiveStateSync * (r.wsSyncLiveState + r.wsOpenAck);
  console.log(`\n=== ${label} (${players} players) ===`);
  console.log(`per resource boot   key exchange + /auth seal + WS keys ${us(r.bootHandshake - r.bootPanelSide)} us (Panel half excluded), /auth response open ${us(r.bootAuthResponse)} us`);
  console.log(`per join            transport session ${us(r.joinCreateSession)} us, key batch JSON ${us(r.joinKeyBatch)} us (x2: playerJoining + requestInit) = ${us(perJoin)} us`);
  console.log(`per player, ongoing C2S live_state frame ${us(r.c2sLiveState)} us @${RATES.c2sLiveState}/s, S2C control frame ${us(r.s2cControl)} us @${RATES.s2cControl}/s, key refill ${us(r.keyRefill)} us @${RATES.keyRefill.toFixed(5)}/s`);
  console.log(`per Panel message   WS seal heartbeat ${us(r.wsSealHeartbeat)} us @${RATES.panelHeartbeat}/s, live-state sync (${(r.syncBytes / 1024).toFixed(0)} KiB JSON: parse + stringify + seal) ${us(r.wsSyncLiveState)} us @${RATES.panelLiveStateSync}/s, WS open ack ${us(r.wsOpenAck)} us`);
  const totalMs = (players * perPlayerSecond + perServerSecond) / 1e6;
  console.log(`steady total        ${(players * perPlayerSecond / 1e6).toFixed(2)} ms/s player transport + ${(perServerSecond / 1e6).toFixed(2)} ms/s Panel socket = ${totalMs.toFixed(2)} ms/s`);
  console.log(`join burst          ${players} joins = ${(players * perJoin / 1e6).toFixed(1)} ms`);
  return { totalMs, perJoin };
}

const file = path.join(ROOT, "Wails/stuff/server/ingress.js");
const current = report(measure(fs.readFileSync(file, "utf8"), "working tree"), "working tree");
if (compareRev) {
  const git = process.env.BENCH_GIT || "git";
  const other = execFileSync(git, ["-C", ROOT, "show", `${compareRev}:Wails/stuff/server/ingress.js`], { encoding: "utf8" });
  const previous = report(measure(other, compareRev), compareRev);
  console.log(`\nsteady ${previous.totalMs.toFixed(2)} -> ${current.totalMs.toFixed(2)} ms/s, per join ${(previous.perJoin / 1000).toFixed(1)} -> ${(current.perJoin / 1000).toFixed(1)} us`);
}
