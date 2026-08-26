#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sharedJsPath = path.join(repoRoot, "Wails", "stuff", "shared", "shared.js");
const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-esx-clientloader-"));
const resourcePath = path.join(fixtureRoot, "es_extended");
const manifestPath = path.join(resourcePath, "fxmanifest.lua");
const statePath = path.join(resourcePath, ".wails-clientloader-state.json");
const consumerPath = path.join(fixtureRoot, "esx_addon");
const consumerManifestPath = path.join(consumerPath, "fxmanifest.lua");

const sha256 = (value) => crypto.createHash("sha256").update(value, "utf8").digest("hex");

function runInstaller(options = {}) {
  const resource = {
    name: "es_extended",
    path: resourcePath,
    manifest: "fxmanifest.lua",
    hasLua: true,
    hasJs: false,
    ignore: false,
    scripts: { client: ["client/main.lua", "client/functions.lua"], server: [], shared: [] },
    clientloader: { entries: [] },
  };
  const child = spawnSync(process.execPath, [sharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({
      mode: "install",
      resources: options.withConsumer === false ? [resource] : [resource, {
        name: "esx_addon",
        path: consumerPath,
        manifest: "fxmanifest.lua",
        hasLua: true,
        hasJs: false,
        ignore: false,
        scripts: { client: ["client/addon.lua"], server: [], shared: ["@es_extended/imports.lua"] },
        clientloader: { entries: [] },
      }],
      ignoredResources: [],
      clientLoaderBlacklist: options.clientLoaderBlacklist ?? [],
      autoClientLoader: true,
    }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(child.status, 0, `installer child failed:\n${child.stdout}\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

try {
  // A consumer that pulls es_extended's shim into its own shared_scripts. That reference is what
  // makes es_extended undeferrable: FiveM runs shared_scripts before any client_script of the same
  // manifest, so the shim calls getSharedObject() before our bootstrap in that resource exists.
  fs.mkdirSync(path.join(consumerPath, "client"), { recursive: true });
  fs.writeFileSync(path.join(consumerPath, "client", "addon.lua"), "print('addon')\n");
  fs.writeFileSync(consumerManifestPath, [
    "fx_version 'cerulean'",
    "game 'gta5'",
    "shared_scripts {",
    "    '@es_extended/imports.lua',",
    "}",
    "client_scripts {",
    "    'client/addon.lua',",
    "}",
    "",
  ].join("\n"));

  fs.mkdirSync(path.join(resourcePath, "client"), { recursive: true });
  fs.writeFileSync(
    path.join(resourcePath, "client", "main.lua"),
    "ESX.PlayerData = {}\nESX.UI = {}\nexports('getSharedObject', function() return ESX end)\n",
  );
  fs.writeFileSync(
    path.join(resourcePath, "client", "functions.lua"),
    "function ESX.SecureNetEvent() end\nfunction ESX.RegisterInput() end\n",
  );

  const original = [
    "fx_version 'cerulean'",
    "game 'gta5'",
    "client_scripts {",
    "    'client/main.lua',",
    "    'client/functions.lua',",
    "}",
    "",
  ].join("\n");
  const previouslyManaged = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '1'",
    "shared_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "-- Wails auto clientloader (managed)",
    "wails_auto_clientloader '1'",
    "client_script '@Wails/stuff/clientloader/clientloader.lua'",
    "clientloader {",
    "    'client/main.lua',",
    "    'client/functions.lua',",
    "}",
    "-- /Wails auto clientloader",
    "fx_version 'cerulean'",
    "game 'gta5'",
    "",
  ].join("\n");

  fs.writeFileSync(manifestPath, previouslyManaged);
  fs.writeFileSync(statePath, JSON.stringify({
    version: 1,
    manifest: "fxmanifest.lua",
    originalBase64: Buffer.from(original, "utf8").toString("base64"),
    originalSha256: sha256(original),
    installedSha256: sha256(previouslyManaged),
    previousSha256: sha256(original),
  }));

  const result = runInstaller();
  assert.deepEqual(result.errors, []);
  assert.match(fs.readFileSync(consumerManifestPath, "utf8"), /wails_auto_clientloader/);

  // es_extended is a shim provider: the addon pulls @es_extended/imports.lua into its own
  // shared_scripts, which FiveM runs before any client_script of that manifest. So the file that
  // registers getSharedObject stays on the native loader and only the tail is deferred.
  const partial = fs.readFileSync(manifestPath, "utf8");
  assert.match(partial, /client_scripts \{\s*'client\/main\.lua',?\s*\}/);
  assert.doesNotMatch(partial, /client_scripts \{[\s\S]*'client\/functions\.lua'/);
  assert.match(partial, /clientloader \{\s*'client\/functions\.lua',?\s*\}/);
  assert.match(partial, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.ok(
    result.clientLoader.warnings.some((warning) =>
      warning.resource === "es_extended" && warning.reason === "partially_converted_shim_provider"),
    "a partially converted shim provider must be reported",
  );

  const second = runInstaller();
  assert.deepEqual(second.errors, []);
  assert.equal(fs.readFileSync(manifestPath, "utf8"), partial);

  // The owner's blacklist keeps a resource entirely on the native loader.
  const blacklisted = runInstaller({ clientLoaderBlacklist: ["es_extended"] });
  assert.deepEqual(blacklisted.errors, []);
  const restored = fs.readFileSync(manifestPath, "utf8");
  assert.match(restored, /client_scripts \{[\s\S]*'client\/main\.lua',[\s\S]*'client\/functions\.lua'/);
  assert.doesNotMatch(restored, /wails_auto_clientloader|@Wails\/stuff\/clientloader\/clientloader\.lua/);
  assert.equal(fs.existsSync(statePath), false);

  // With nothing referencing it and no blacklist entry, the same resource converts completely:
  // coverage is no longer decided by a hardcoded name.
  const converted = runInstaller({ withConsumer: false });
  assert.deepEqual(converted.errors, []);
  assert.equal(converted.clientLoader.installed, 1);
  const full = fs.readFileSync(manifestPath, "utf8");
  assert.match(full, /clientloader \{[\s\S]*'client\/main\.lua',[\s\S]*'client\/functions\.lua'/);
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

console.log("ESX Auto Clientloader compatibility regression: PASS");
