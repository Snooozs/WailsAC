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

const sha256 = (value) => crypto.createHash("sha256").update(value, "utf8").digest("hex");

function runInstaller() {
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
      resources: [resource],
      ignoredResources: [],
      autoClientLoader: true,
    }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(child.status, 0, `installer child failed:\n${child.stdout}\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

try {
  fs.mkdirSync(path.join(resourcePath, "client"), { recursive: true });
  fs.writeFileSync(path.join(resourcePath, "client", "main.lua"), "ESX.PlayerData = {}\nESX.UI = {}\n");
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
  assert.equal(result.clientLoader.installed, 0);
  assert.equal(result.clientLoader.restored, 1);
  const restored = fs.readFileSync(manifestPath, "utf8");
  assert.match(restored, /client_scripts \{[\s\S]*'client\/main\.lua',[\s\S]*'client\/functions\.lua'/);
  assert.match(restored, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.doesNotMatch(restored, /wails_auto_clientloader|@Wails\/stuff\/clientloader\/clientloader\.lua/);
  assert.equal(fs.existsSync(statePath), false);

  const second = runInstaller();
  assert.deepEqual(second.errors, []);
  assert.equal(second.clientLoader.installed, 0);
  assert.equal(fs.readFileSync(manifestPath, "utf8"), restored);
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

console.log("ESX Auto Clientloader compatibility regression: PASS");
