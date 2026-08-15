import { describe, expect, it } from "vitest";
import type { UpdateBundleFile } from "@wails/types";
import { findUnobfuscatedLuaFiles } from "./release-obfuscation.js";

const luraphOutput = "-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]  return({a=function(x)return x end})";

function bundleFile(path: string, source: string): UpdateBundleFile {
  return { path, contentBase64: Buffer.from(source, "utf8").toString("base64") };
}

describe("release Lua obfuscation gate", () => {
  it("accepts the protected client/server/loader output and verbatim shared shim", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("fxmanifest.lua", "fx_version 'cerulean'"),
      bundleFile("stuff/client/client.lua", luraphOutput),
      bundleFile("stuff/server/server.LUA", `\ufeff${luraphOutput.replace("  return", "\r\nreturn")}`),
      bundleFile("stuff/shared/shared.lua", "local resource = GetCurrentResourceName()"),
      bundleFile("stuff/clientloader/clientloader.lua", luraphOutput),
      bundleFile("web/ui.js", "console.log('ok')"),
    ])).toEqual([]);
  });

  it("rejects readable, merely minified, and falsely labelled Lua", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("stuff/client/client.lua", "local player = PlayerPedId()\nreturn player"),
      bundleFile("stuff/server/server.lua", "local a=1;return a"),
      bundleFile("stuff/clientloader/clientloader.lua", "TriggerServerEvent('loader')"),
      bundleFile("stuff/shared/fake.lua", "-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\nprint('not protected')"),
    ])).toEqual([
      "stuff/client/client.lua",
      "stuff/clientloader/clientloader.lua",
      "stuff/server/server.lua",
      "stuff/shared/fake.lua",
    ]);
  });

  it("does not exempt nested files merely named fxmanifest.lua", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("nested/fxmanifest.lua", "fx_version 'cerulean'"),
      bundleFile("nested/stuff/shared/shared.lua", "return true"),
      bundleFile("nested/stuff/clientloader/clientloader.lua", "return true"),
    ])).toEqual([
      "nested/fxmanifest.lua",
      "nested/stuff/clientloader/clientloader.lua",
      "nested/stuff/shared/shared.lua",
    ]);
  });
});
