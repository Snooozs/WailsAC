#!/usr/bin/env node
// A NUI fetch that Lua never answers must not freeze the client->server channel without a trace.
//
// ui.js sends nothing while a control frame is in flight (pumpSends awaits controlQueue), and every
// control frame and every packet ends in a fetch to a Lua NUI callback. Before 2026-12-02 neither
// fetch had a time limit: one unanswered callback stopped every later heartbeat and live_state, the
// server saw only `heartbeat_stale_all_channels` and dropped the player ~15 s later (Crimelife,
// toestring, four joins: first heartbeat, transport_ready, routing ack, then nothing).
//
// Now both waits are bounded (NUI_CALL_TIMEOUT_MS) below the server's miss threshold, a hung control
// frame reports `control_failed` with `timeout:<message type>`, a hung packet reports `send_failed`
// with `timeout:packet:<kind>`, and the queue moves on. client.lua forwards both codes over the static
// wails:clientProtocolFailure event, which the server logs with the detail before dropping the player.
//
// The real transport block of ui.js runs in a sandbox next to the real ingress.js transport; only the
// 12 s limit is shortened by the sandbox's setTimeout. Two source mutations must each fail.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const uiSource = fs.readFileSync(path.join(ROOT, "Wails/web/ui.js"), "utf8").replace(/\r\n?/g, "\n");
const ingressFile = path.join(ROOT, "Wails/stuff/server/ingress.js");
const serverLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/server.lua"), "utf8");
const clientLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/client/client.lua"), "utf8").replace(/\r\n?/g, "\n");

const START = "// === WAILS SECURE TRANSPORT (browser) START ===";
const END = "// === WAILS SECURE TRANSPORT (browser) END ===";
const transportBlock = uiSource.slice(uiSource.indexOf(START), uiSource.indexOf(END));
assert.ok(transportBlock.length > 1000, "secure transport block of ui.js");

function loadTransportCore() {
  const source = fs.readFileSync(ingressFile, "utf8");
  const cjsModule = { exports: {} };
  const before = {
    unhandledRejection: new Set(process.listeners("unhandledRejection")),
    uncaughtException: new Set(process.listeners("uncaughtException")),
  };
  try {
    new Function("require", "module", "exports", "global", "onNet", "emit", "emitNet", source)(
      require, cjsModule, () => {}, { WebSocket: function TestWebSocket() {} },
    );
  } finally {
    for (const eventName of ["unhandledRejection", "uncaughtException"]) {
      for (const listener of process.listeners(eventName)) {
        if (!before[eventName].has(listener)) process.removeListener(eventName, listener);
      }
    }
  }
  return cjsModule.exports;
}
const transport = loadTransportCore();

const realSetTimeout = setTimeout;
const SCALED_LIMIT_MS = 120;
const pause = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));

async function scenario(block) {
  const listeners = [];
  const calls = [];
  const hang = new Set();
  const context = vm.createContext({
    console, crypto: crypto.webcrypto, TextEncoder, TextDecoder, Uint8Array, DataView, BigInt, JSON, Math, Date, Promise,
    CustomEvent: class { constructor(type, options = {}) { this.type = type; this.detail = options.detail; } },
    setTimeout: (fn, ms) => realSetTimeout(fn, ms >= 12000 ? SCALED_LIMIT_MS : ms),
    clearTimeout,
    btoa: (value) => Buffer.from(value, "binary").toString("base64"),
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    GetParentResourceName: () => "Wails",
    fetch: (url, options) => {
      const name = String(url).split("/").pop();
      const body = JSON.parse(options.body);
      calls.push({ name, body });
      if (hang.has(name)) {
        hang.delete(name);
        return new Promise(() => {});
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
    },
    window: {
      addEventListener: (type, listener) => { if (type === "message") listeners.push(listener); },
      dispatchEvent: () => true,
    },
  });
  vm.runInContext(block, context, { filename: "ui.js" });
  const capability = calls.find((call) => call.name === "secure_transport_browser_ready").body.browserCapability;
  const post = (data) => listeners[0]({ data: { ...data, browserCapability: capability } });
  const packets = () => calls.filter((call) => call.name === "secure_transport_packet");
  const statuses = () => calls.filter((call) => call.name === "secure_transport_status").map((call) => call.body);
  const id = 300 + Math.floor(Math.random() * 1000);
  const session = transport.newSession(id);
  const config = transport.publicSessionConfig(session);
  post({ type: "secure_transport_init", data: { configJson: JSON.stringify(config) } });
  await pause(30);
  const send = (messageType, payload, priority = "normal") => post({
    type: "secure_transport_send",
    data: { sessionId: config.sessionId, epoch: config.epoch, messageType, payload, priority, lane: 1 },
  });
  const control = (messageType) => post({
    type: "secure_transport_control",
    data: { lane: 1, frameJson: transport.encryptServerFrame(session, messageType, { phase: "loading", admitted: false }, 0) },
  });
  const result = { statuses: [] };

  // 1. a control frame whose Lua callback never answers, followed by the live_state Lua queues next
  hang.add("secure_transport_control");
  control("session_gate");
  await pause(10);
  send("live_state", { n: 1 });
  await pause(40);
  result.packetsWhileHung = packets().length;
  await pause(SCALED_LIMIT_MS + 80);
  result.packetsAfterControlTimeout = packets().length;
  result.statuses.push(...statuses().map((status) => `${status.code}|${status.detail}`));
  if (packets().length) {
    const decrypted = transport.decryptClientFrame(id, 0, packets()[0].body.frameJson);
    result.firstPacket = decrypted.ok ? decrypted.kind : `bad:${decrypted.error}`;
  }

  // 2. a packet callback that never answers, then the next heartbeat; reportStatus throttles one
  // status per session and 2 s, so wait that out first
  await pause(2100);
  hang.add("secure_transport_packet");
  const before = packets().length;
  send("heartbeat", { n: 2 }, "critical");
  send("live_state", { n: 3 });
  await pause(SCALED_LIMIT_MS + 120);
  result.packetsAfterPacketTimeout = packets().length - before;
  result.statuses = statuses().map((status) => `${status.code}|${status.detail}`);
  transport.destroySession(id);
  return result;
}

const expected = {
  packetsWhileHung: 0,
  packetsAfterControlTimeout: 1,
  firstPacket: "live_state",
  packetsAfterPacketTimeout: 2,
  statuses: ["control_failed|timeout:session_gate", "send_failed|timeout:packet:heartbeat"],
};
const actual = await scenario(transportBlock);
assert.deepEqual(
  { ...actual, statuses: actual.statuses },
  expected,
  "a Lua callback that never answers is reported by name and the send queue moves on",
);

// The limit stays below the point where the server drops a silent client, so the named status arrives first.
const limit = Number(transportBlock.match(/const NUI_CALL_TIMEOUT_MS = (\d+);/)[1]);
const threshold = Number(serverLua.match(/local CLIENT_HEARTBEAT_MISS_THRESHOLD_MS = (\d+)/)[1]);
assert.ok(limit <= threshold, `NUI_CALL_TIMEOUT_MS (${limit}) must not exceed the server miss threshold (${threshold})`);
assert.ok(limit >= 10000, "a slow but working callback keeps at least 10 s");
// client.lua forwards exactly these two codes over the static event, bypassing the stuck NUI channel.
assert.match(clientLua, /or data\.code == 'control_failed'[\s\S]{0,120}or data\.code == 'send_failed'[\s\S]{0,200}Trusted\.ReportClientProtocolFailure\(/);

const mutations = [
  ["the control queue waits for ever", (s) => s.replace(
    "return withNuiTimeout(Promise.resolve().then(operation), statusCode === 'init_failed' ? 'init' : 'control')",
    "return Promise.resolve().then(operation)",
  )],
  ["a packet waits for ever", (s) => s.replace(
    "await withNuiTimeout(nuiCallback('secure_transport_packet', {",
    "await (nuiCallback('secure_transport_packet', {",
  ).replace("}), 'packet:' + data.messageType);", "}));")],
];
let caught = 0;
for (const [name, mutate] of mutations) {
  const mutated = mutate(transportBlock);
  assert.notEqual(mutated, transportBlock, `mutation anchor missing: ${name}`);
  const result = await scenario(mutated);
  assert.notDeepEqual(result, expected, `mutation survived: ${name}`);
  caught += 1;
}
console.log(`NUI callback time limit (real ui.js transport): PASS (control and packet hang, ${caught} mutations caught)`);
process.exit(0);
