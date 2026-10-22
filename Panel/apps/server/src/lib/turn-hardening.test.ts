import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const compose = readFileSync(resolve(__dirname, "../../../../docker-compose.prod.yml"), "utf8")
  .replace(/\r\n/g, "\n");

/** The `command:` list of the coturn service, one entry per argument. */
function coturnArguments(): string[] {
  const start = compose.indexOf("\n  coturn:");
  expect(start).toBeGreaterThan(-1);
  const rest = compose.slice(start + 1);
  const end = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  const service = end === -1 ? rest : rest.slice(0, end + 1);
  const command = service.slice(service.indexOf("command:"), service.indexOf("ports:"));
  return [...command.matchAll(/^\s+- "([^"]+)"/gm)].map((match) => match[1]!);
}

describe("production coturn", () => {
  const args = coturnArguments();

  it("only relays to public peers", () => {
    const denied = args.filter((arg) => arg.startsWith("--denied-peer-ip=")).map((arg) => arg.split("=")[1]);
    expect(denied).toEqual(expect.arrayContaining([
      "0.0.0.0-0.255.255.255",
      "10.0.0.0-10.255.255.255",
      "100.64.0.0-100.127.255.255",
      "127.0.0.0-127.255.255.255",
      "169.254.0.0-169.254.255.255",
      "172.16.0.0-172.31.255.255",
      "192.0.0.0-192.0.0.255",
      "192.168.0.0-192.168.255.255",
      "198.18.0.0-198.19.255.255",
    ]));
  });

  it("uses only the peer-ip syntax the coturn manual documents", () => {
    // turnserver.conf and the man page document a single IP or an IPv4 range a-b. CIDR and IPv6
    // are not documented for this option; an unsupported value can keep coturn from starting, so
    // add one only after checking it against the coturn image in use.
    const denied = args.filter((arg) => arg.startsWith("--denied-peer-ip=")).map((arg) => arg.split("=")[1]!);
    expect(denied.length).toBeGreaterThan(0);
    for (const value of denied) expect(value).toMatch(/^\d{1,3}(?:\.\d{1,3}){3}-\d{1,3}(?:\.\d{1,3}){3}$/);
  });

  it("refuses multicast peers and TCP relay allocations", () => {
    expect(args).toContain("--no-multicast-peers");
    expect(args).toContain("--no-tcp-relay");
  });

  it("sets no per-user quota, because every viewer shares one TURN username", () => {
    expect(args.some((arg) => arg.includes("quota"))).toBe(false);
  });

  it("keeps the authentication and port arguments", () => {
    expect(args.every((arg) => arg.startsWith("-"))).toBe(true);
    expect(args).toEqual(expect.arrayContaining([
      "-n",
      "--use-auth-secret",
      "--static-auth-secret=${TURN_SECRET}",
      "--min-port=49160",
      "--max-port=49359",
      "--external-ip=${TURN_EXTERNAL_IP}",
    ]));
  });

  it("publishes exactly the relay range coturn allocates from", () => {
    // A relay port coturn hands out but Docker does not publish is a candidate no peer can reach.
    const service = compose.slice(compose.indexOf("\n  coturn:"));
    const published = service.match(/"(\d+)-(\d+):(\d+)-(\d+)\/udp"/);
    const min = Number(args.find((arg) => arg.startsWith("--min-port="))?.split("=")[1]);
    const max = Number(args.find((arg) => arg.startsWith("--max-port="))?.split("=")[1]);
    expect(published?.slice(1).map(Number)).toEqual([min, max, min, max]);
  });

  it("offers far more relay ports than one stream's connections can consume", () => {
    // Each Multistream connection allocates at least one relay port per side. 41 ports ran out
    // after a handful of streams; the range must stay roomy even if a browser pools allocations.
    const min = Number(args.find((arg) => arg.startsWith("--min-port="))?.split("=")[1]);
    const max = Number(args.find((arg) => arg.startsWith("--max-port="))?.split("=")[1]);
    expect(max - min + 1).toBeGreaterThanOrEqual(200);
  });
});
