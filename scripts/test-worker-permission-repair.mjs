#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ingress = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/ingress.js"), "utf8");

function templateConstant(name) {
  const marker = `const ${name} = String.raw\``;
  const start = ingress.indexOf(marker);
  assert.notEqual(start, -1, `${name} must exist`);
  const bodyStart = start + marker.length;
  const end = ingress.indexOf("`;", bodyStart);
  assert.notEqual(end, -1, `${name} must have a closing template delimiter`);
  return ingress.slice(bodyStart, end);
}

const windowsScript = templateConstant("WINDOWS_WORKER_PERMISSION_REPAIR_SCRIPT");
const posixScript = templateConstant("POSIX_WORKER_PERMISSION_REPAIR_SCRIPT");
assert.match(windowsScript, /Sort-Object -Unique/);
assert.match(windowsScript, /FileAttributes\]::ReparsePoint/);
assert.match(windowsScript, /worker_permission_cfg_ambiguous/);
assert.match(posixScript, /\[ -L "\$candidate" \] && continue/);
assert.match(posixScript, /worker_permission_cfg_ambiguous/);
assert.doesNotMatch(windowsScript, /Get-ChildItem[^\n]*-Recurse/);
assert.doesNotMatch(posixScript, /find\s+\//);

function runRepair(resourcePath) {
  const env = { ...process.env, WAILS_RESOURCE_PATH: resourcePath };
  const command = process.platform === "win32" ? "powershell.exe" : "/bin/sh";
  const args = process.platform === "win32"
    ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", windowsScript]
    : ["-s"];
  const result = spawnSync(command, args, {
    cwd: resourcePath,
    encoding: "utf8",
    env,
    input: process.platform === "win32" ? undefined : posixScript,
    maxBuffer: 4096,
    timeout: 8000,
    windowsHide: true,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-worker-permission-"));
try {
  const profileRoot = path.join(testRoot, "profile");
  const resourcePath = path.join(profileRoot, "resources", "Wails");
  fs.mkdirSync(resourcePath, { recursive: true });
  const configPath = path.join(profileRoot, "server.cfg");
  const original = [
    "## Wails Anticheat",
    'add_unsafe_child_process_permission "Wails"',
    "add_ace resource.Wails command allow",
    "ensure Wails",
    "",
  ].join(os.EOL);
  fs.writeFileSync(configPath, original, "utf8");

  assert.equal(runRepair(resourcePath), "worker_permission_added");
  const updated = fs.readFileSync(configPath, "utf8");
  assert.match(
    updated,
    /add_unsafe_child_process_permission "Wails"\r?\nadd_unsafe_worker_permission "Wails"\r?\nadd_ace resource\.Wails command allow/,
  );
  assert.equal((updated.match(/add_unsafe_worker_permission "Wails"/g) ?? []).length, 1);
  assert.equal(
    fs.readFileSync(`${configPath}.wails-before-worker-permission.bak`, "utf8"),
    original,
  );
  assert.equal(runRepair(resourcePath), "worker_permission_present_in_cfg");

  const secondConfig = path.join(profileRoot, "secondary.cfg");
  fs.writeFileSync(secondConfig, 'add_unsafe_child_process_permission "Wails"\n', "utf8");
  const beforeAmbiguous = fs.readFileSync(configPath, "utf8");
  assert.equal(runRepair(resourcePath), "worker_permission_cfg_ambiguous");
  assert.equal(fs.readFileSync(configPath, "utf8"), beforeAmbiguous);

  fs.rmSync(secondConfig);
  fs.writeFileSync(configPath, "ensure Wails\n", "utf8");
  assert.equal(runRepair(resourcePath), "worker_permission_cfg_not_found");
  assert.equal(fs.readFileSync(configPath, "utf8"), "ensure Wails\n");
} finally {
  fs.rmSync(testRoot, { recursive: true, force: true });
}

console.log(`worker permission config repair (${process.platform}): PASS`);
