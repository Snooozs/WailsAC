import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { UpdateBundleFile } from "@wails/types";
import { findUnobfuscatedLuaFiles } from "./release-obfuscation.js";

const luraphOutput = "-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]  return({a=function(x)return x end})";

function bundleFile(path: string, source: string): UpdateBundleFile {
  return { path, contentBase64: Buffer.from(source, "utf8").toString("base64") };
}

describe("release Lua obfuscation gate", () => {
  it("accepts recognized Luraph output and exempts the manifest and installed loader", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("fxmanifest.lua", "fx_version 'cerulean'"),
      bundleFile("stuff/clientloader/clientloader.lua", readFileSync(
        resolve(__dirname, "../../../../../Wails/stuff/clientloader/clientloader.lua"), "utf8",
      )),
      bundleFile("stuff/client/client.lua", luraphOutput),
      bundleFile("stuff/server/server.LUA", `\ufeff${luraphOutput.replace("  return", "\r\nreturn")}`),
      bundleFile("web/ui.js", "console.log('ok')"),
    ])).toEqual([]);
  });

  it("rejects readable, merely minified, and falsely labelled Lua", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("stuff/client/client.lua", "local player = PlayerPedId()\nreturn player"),
      bundleFile("stuff/server/server.lua", "local a=1;return a"),
      bundleFile("stuff/shared/fake.lua", "-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\nprint('not protected')"),
    ])).toEqual([
      "stuff/client/client.lua",
      "stuff/server/server.lua",
      "stuff/shared/fake.lua",
    ]);
  });

  it("does not exempt nested files merely named fxmanifest.lua", () => {
    expect(findUnobfuscatedLuaFiles([
      bundleFile("nested/fxmanifest.lua", "fx_version 'cerulean'"),
    ])).toEqual(["nested/fxmanifest.lua"]);
  });

  it("limits the loader exception to its complete path, with existing path normalization", () => {
    const source = "CreateThread(function() Wait(0) end)";
    expect(findUnobfuscatedLuaFiles([
      bundleFile(".\\stuff\\clientloader\\clientloader.lua", source),
      bundleFile("STUFF/CLIENTLOADER/CLIENTLOADER.LUA", source),
      bundleFile("clientloader.lua", source),
      bundleFile("stuff/client/clientloader.lua", source),
      bundleFile("nested/stuff/clientloader/clientloader.lua", source),
      bundleFile("stuff/clientloader/other.lua", source),
    ])).toEqual([
      "clientloader.lua",
      "nested/stuff/clientloader/clientloader.lua",
      "stuff/client/clientloader.lua",
      "stuff/clientloader/other.lua",
    ]);
  });
});
