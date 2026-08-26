import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..", "resource");
const read = (name: string) => readFileSync(path.join(root, name), "utf8");
const clientLua = read("client.lua");
const nuiJs = read("nui.js");
const manifest = read("fxmanifest.lua");

describe("test bridge resource", () => {
  it("refuses to run unless the server convar enables it", () => {
    expect(clientLua).toMatch(/GetConvar\('wails_testbridge_enabled', '0'\) ~= '1'/);
  });

  it("refuses to run without a port and a token", () => {
    expect(clientLua).toMatch(/#bridgeToken < 8/);
    expect(clientLua).toMatch(/bridgePort <= 0 or bridgePort > 65535/);
  });

  it("never contacts anything but loopback", () => {
    expect(nuiJs).toMatch(/http:\/\/127\.0\.0\.1/);
    const externalOrigins = nuiJs.match(/https?:\/\/(?!127\.0\.0\.1)[^`"'\s$]+/g) ?? [];
    expect(externalOrigins).toEqual([]);
  });

  it("sends the shared token on every bridge request", () => {
    const bridgeCalls = nuiJs.match(/fetch\(`\$\{base\}[^)]*\)/gs) ?? [];
    expect(bridgeCalls.length).toBeGreaterThan(0);
    for (const call of bridgeCalls) expect(call).toMatch(/x-wails-bridge-token/);
  });

  it("only loads text chunks, never bytecode", () => {
    expect(clientLua).toMatch(/load\(command\.body, '@@testbridge', 't'\)/);
  });

  it("says in the manifest that it must never ship", () => {
    expect(manifest).toMatch(/DEVELOPMENT ONLY/);
    expect(manifest).toMatch(/Never ship this/);
  });

  it("is a client-only resource", () => {
    expect(manifest).not.toMatch(/server_script/);
    expect(clientLua).toMatch(/if IsDuplicityVersion\(\) then return end/);
  });
});
