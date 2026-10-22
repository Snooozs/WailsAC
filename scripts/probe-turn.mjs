#!/usr/bin/env node
// Read-only reachability check of the TURN/STUN port, run from the network you want to test (a
// staff member's, a player's). Sends one STUN Binding request and one credential-less Allocate over
// UDP and over TCP. Nothing is allocated: coturn answers the Allocate with 401 and its realm.
//
//   node scripts/probe-turn.mjs <host> [port=3478]
//
// Exit code 0 when all four probes pass. Not part of npm run test:security (needs the network).
import crypto from "node:crypto";
import dgram from "node:dgram";
import net from "node:net";

const host = process.argv[2];
const port = Number(process.argv[3] ?? 3478);
const TIMEOUT_MS = 3000;
if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("usage: node scripts/probe-turn.mjs <host> [port=3478]");
  process.exit(2);
}

const MAGIC = 0x2112a442;

function request(type, attributes = Buffer.alloc(0)) {
  const message = Buffer.alloc(20 + attributes.length);
  message.writeUInt16BE(type, 0);
  message.writeUInt16BE(attributes.length, 2);
  message.writeUInt32BE(MAGIC, 4);
  crypto.randomBytes(12).copy(message, 8);
  attributes.copy(message, 20);
  return message;
}

const binding = () => request(0x0001);
const allocate = () => request(0x0003, Buffer.from([0x00, 0x19, 0x00, 0x04, 17, 0, 0, 0]));

function decode(message) {
  const result = { type: message.readUInt16BE(0), realm: null, error: null, mapped: null, software: null };
  let offset = 20;
  while (offset + 4 <= message.length) {
    const kind = message.readUInt16BE(offset);
    const length = message.readUInt16BE(offset + 2);
    const value = message.subarray(offset + 4, offset + 4 + length);
    if (kind === 0x0020 && value.length >= 8) {
      const cookie = [0x21, 0x12, 0xa4, 0x42];
      result.mapped = `${[4, 5, 6, 7].map((i) => value[i] ^ cookie[i - 4]).join(".")}:${value.readUInt16BE(2) ^ 0x2112}`;
    } else if (kind === 0x0014) result.realm = value.toString();
    else if (kind === 0x0009 && value.length >= 4) result.error = value[2] * 100 + value[3];
    else if (kind === 0x8022) result.software = value.toString();
    offset += 4 + length + ((4 - (length % 4)) % 4);
  }
  return result;
}

function overUdp(message) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const started = Date.now();
    const timer = setTimeout(() => { socket.close(); resolve({ ok: false, why: `no reply in ${TIMEOUT_MS / 1000} s` }); }, TIMEOUT_MS);
    socket.on("message", (reply) => {
      clearTimeout(timer);
      socket.close();
      resolve({ ok: true, ms: Date.now() - started, ...decode(reply) });
    });
    socket.on("error", (error) => { clearTimeout(timer); resolve({ ok: false, why: error.code ?? String(error) }); });
    socket.send(message, port, host);
  });
}

function overTcp(message) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port, timeout: TIMEOUT_MS });
    const finish = (value) => { socket.destroy(); resolve(value); };
    socket.on("connect", () => socket.write(message));
    socket.on("data", (reply) => finish({ ok: true, ms: Date.now() - started, ...decode(reply) }));
    socket.on("timeout", () => finish({ ok: false, why: `no reply in ${TIMEOUT_MS / 1000} s` }));
    socket.on("error", (error) => finish({ ok: false, why: error.code ?? String(error) }));
  });
}

const rows = [
  ["UDP  STUN binding", await overUdp(binding()), (r) => `${r.ms} ms, this network appears as ${r.mapped}`],
  ["TCP  STUN binding", await overTcp(binding()), (r) => `${r.ms} ms, this network appears as ${r.mapped}`],
  ["UDP  allocate without credentials", await overUdp(allocate()), (r) => allocateText(r)],
  ["TCP  allocate without credentials", await overTcp(allocate()), (r) => allocateText(r)],
];

function allocateText(r) {
  return r.error === 401
    ? `${r.ms} ms, 401 as expected, realm ${r.realm}`
    : `${r.ms} ms, answered with ${r.error ?? "type 0x" + r.type.toString(16)} (a TURN server should say 401)`;
}

console.log(`TURN/STUN check of ${host}:${port}`);
for (const [label, result, describe] of rows) {
  console.log(`  ${result.ok ? "PASS" : "FAIL"}  ${label.padEnd(36)}${result.ok ? describe(result) : result.why}`);
}

const [udpBinding, tcpBinding] = rows.map((row) => row[1]);
console.log();
if (rows.every((row) => row[1].ok)) {
  console.log("Reachable over UDP and TCP. The relay media ports (UDP) are not covered by this check.");
} else if (!udpBinding.ok && tcpBinding.ok) {
  console.log("UDP does not reach the server from here, TCP does. A browser or the game never falls back from UDP to");
  console.log("TCP by itself, so a relay offered only as turn:host:port gets no address. Check on the server side:");
  console.log("  - the provider/cloud firewall and the host firewall allow UDP 3478 and UDP 49160-49359 (not only TCP)");
  console.log("  - `docker compose ... ps coturn` shows 3478/udp and the 49160-49359/udp range published");
  console.log("  - `tcpdump -ni any udp port 3478` while this runs: packets arriving but no reply points at the");
  console.log("    container, no packets at all point at a firewall in front of the host");
} else {
  console.log("The server does not answer on this port from this network.");
}
process.exit(rows.every((row) => row[1].ok) ? 0 : 1);
