import { describe, expect, it } from "vitest";
import type { UpdateBundleFile } from "@wails/types";
import { findUnobfuscatedLuaFiles } from "./release-obfuscation.js";

const luraphOutput = "-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]  return({a=function(x)return x end})";

// What Luraph v15.1 writes for the FiveM target (banner, blank line, `return setmetatable({`).
const luraphV15Output = "-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]\n\nreturn setmetatable({[14]=assert,e=function(J,Q)return J end},{})";

// What scripts/shared-obfuscation.mjs writes for shared.lua / clientloader.lua: the Wails Obfuscator's own
// real signature is suppressed (--no-header) and replaced with this disguised, Luraph-sounding line instead
// (WailsAC-only cosmetic choice, 2026-11-06; the tool itself still produced the file, unchanged). Deliberately
// byte-identical to the real Luraph v15.1 banner text above (luraphV15Output) - the body shape never matches
// (no `return(`/`return setmetatable({` immediately after), so isLuraphObfuscatedLua must still say no to
// this; only isWailsObfuscatedLua's path-scoped check may accept it, which the test below for "readable
// shared.lua/clientloader.lua" and the shared-banner-text test immediately below pin together.
const wailsBanner = "-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]";
const wailsOutput = `${wailsBanner}\n\nlocal qIWAX=41086 return qIWAX`;

function bundleFile(path: string, source: string): UpdateBundleFile {
  return { path, contentBase64: Buffer.from(source, "utf8").toString("base64") };
}

describe("release Lua obfuscation gate", () => {
  it("accepts recognized Luraph output and exempts only the manifest", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("fxmanifest.lua", "fx_version 'cerulean'"),
      // The auto clientloader's readiness check (AGENTS.md, "Resource interlock") replaced the
      // 2026-07 exemption: it now needs the same protection as every other Lua file.
      bundleFile("stuff/clientloader/clientloader.lua", luraphOutput),
      bundleFile("stuff/client/client.lua", luraphOutput),
      bundleFile("stuff/server/server.LUA", `﻿${luraphOutput.replace("  return", "\r\nreturn")}`),
      bundleFile("web/ui.js", "console.log('ok')"),
    ])).toEqual([]);
  });

  it("accepts Luraph v15.1 output as well", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("stuff/client/client.lua", luraphV15Output),
      bundleFile("stuff/server/server.lua", luraphV15Output),
      bundleFile("stuff/shared/shared.lua", luraphV15Output),
      bundleFile("stuff/clientloader/clientloader.lua", luraphV15Output),
    ])).toEqual([]);
  });

  it("rejects readable, merely minified, and falsely labelled Lua, including the clientloader", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("stuff/client/client.lua", "local player = PlayerPedId()\nreturn player"),
      bundleFile("stuff/server/server.lua", "local a=1;return a"),
      bundleFile("stuff/shared/fake.lua", "-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\nprint('not protected')"),
      bundleFile("stuff/shared/fake15.lua", "-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]\nreturn setmetatable_not_called\nprint('not protected')"),
      bundleFile("stuff/clientloader/clientloader.lua", "CreateThread(function() Wait(0) end)"),
    ])).toEqual([
      "stuff/client/client.lua",
      "stuff/clientloader/clientloader.lua",
      "stuff/server/server.lua",
      "stuff/shared/fake.lua",
      "stuff/shared/fake15.lua",
    ]);
  });

  it("does not exempt nested files merely named fxmanifest.lua", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("nested/fxmanifest.lua", "fx_version 'cerulean'"),
    ])).toEqual(["nested/fxmanifest.lua"]);
  });

  it("accepts the Wails Obfuscator banner for shared.lua and clientloader.lua only", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("stuff/shared/shared.lua", wailsOutput),
      bundleFile("Stuff/Shared/shared.lua", wailsOutput),
      bundleFile("stuff/shared/shared.lua", `﻿${wailsOutput.replace("\n\n", "\r\n")}`),
      bundleFile("stuff/clientloader/clientloader.lua", wailsOutput),
      bundleFile("Stuff/Clientloader/Clientloader.lua", wailsOutput),
    ])).toEqual([]);
  });

  it("does not accept the Wails Obfuscator banner anywhere else, or on readable shared.lua/clientloader.lua", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("stuff/client/client.lua", wailsOutput),
      bundleFile("stuff/server/server.lua", wailsOutput),
      bundleFile("stuff/shared/shared.lua", "local readable = true"),
      bundleFile("stuff/clientloader/clientloader.lua", "local readable = true"),
    ])).toEqual([
      "stuff/client/client.lua",
      "stuff/clientloader/clientloader.lua",
      "stuff/server/server.lua",
      "stuff/shared/shared.lua",
    ]);
  });
});
