// Ban hologram logo: the signed update bundle carries no web/logo.png, so a self-updated server has
// none and the engine draws a blue placeholder box. ingress.js writes an embedded 256px copy at boot
// when the file is missing, and client.lua only builds the texture from a file that is really a PNG.
// Runs the shipped writer against a temp directory. Nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const ingress = read("../Wails/stuff/server/ingress.js");
const client = read("../Wails/stuff/client/client.lua");
const manifest = read("../Wails/fxmanifest.lua");
const server = read("../Wails/stuff/server/server.lua");

const start = ingress.indexOf("const HOLOGRAM_LOGO_PNG_BASE64 = '");
const callAt = ingress.indexOf("\nensureHologramLogoFile();\n", start);
assert.ok(start > 0 && callAt > start, "logo writer not found");
const source = ingress.slice(start, callAt);

const embedded = ingress.match(/const HOLOGRAM_LOGO_PNG_BASE64 = '([A-Za-z0-9+/=]+)';/)[1];
const png = Buffer.from(embedded, "base64");
assert.equal(png.readUInt32BE(0), 0x89504e47, "the embedded asset is a PNG");
assert.equal(png.readUInt32BE(16), 256, "256px wide");
assert.equal(png.readUInt32BE(20), 256, "256px high");
assert.ok(png.length >= 1024 && png.length < 64 * 1024, "small enough to live in ingress.js");

const run = (resourcePath, resourceName = "Wails") => new Function(
  "nodeFs", "nodePath", "nodeCrypto", "global", "currentResourceName",
  `${source}\nreturn ensureHologramLogoFile();`,
)(fs, path, crypto, { GetResourcePath: () => resourcePath }, resourceName);

const fresh = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wails-logo-"));
  fs.mkdirSync(path.join(root, "web"));
  return root;
};
const logoOf = (root) => path.join(root, "web", "logo.png");
const leftovers = (root) => fs.readdirSync(path.join(root, "web")).filter((name) => name.endsWith(".tmp"));

// Missing: written, complete, no temp file left behind.
{
  const root = fresh();
  assert.equal(run(root), "written");
  assert.deepEqual(fs.readFileSync(logoOf(root)), png);
  assert.deepEqual(leftovers(root), []);
  // A second boot leaves it alone.
  const before = fs.statSync(logoOf(root)).mtimeMs;
  assert.equal(run(root), "present");
  assert.equal(fs.statSync(logoOf(root)).mtimeMs, before);
  fs.rmSync(root, { recursive: true, force: true });
}
// The shipped high-resolution logo of a fresh install is never replaced.
{
  const root = fresh();
  const shipped = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(5000, 7)]);
  fs.writeFileSync(logoOf(root), shipped);
  assert.equal(run(root), "present");
  assert.deepEqual(fs.readFileSync(logoOf(root)), shipped);
  fs.rmSync(root, { recursive: true, force: true });
}
// An empty or truncated file (an interrupted copy) is replaced.
{
  const root = fresh();
  fs.writeFileSync(logoOf(root), "");
  assert.equal(run(root), "written");
  assert.deepEqual(fs.readFileSync(logoOf(root)), png);
  fs.rmSync(root, { recursive: true, force: true });
}
// A directory in its place, a missing web folder and an unusable resource path change nothing and never throw.
{
  const root = fresh();
  fs.mkdirSync(logoOf(root));
  assert.equal(run(root), "unsafe_target");
  assert.ok(fs.statSync(logoOf(root)).isDirectory());
  fs.rmSync(root, { recursive: true, force: true });

  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "wails-logo-"));
  assert.equal(run(bare), "failed");
  assert.deepEqual(fs.readdirSync(bare), []);
  fs.rmSync(bare, { recursive: true, force: true });

  assert.equal(run("relative/path"), "unavailable");
  assert.equal(run(undefined), "unavailable");
  assert.equal(run(`${os.tmpdir()}\n`), "unavailable");
  assert.equal(run(os.tmpdir(), null), "unavailable");
}
// A symlinked logo is not followed (skipped where the platform does not allow creating one).
{
  const root = fresh();
  const outside = path.join(root, "outside.bin");
  fs.writeFileSync(outside, "keep");
  try {
    fs.symlinkSync(outside, logoOf(root));
    assert.equal(run(root), "unsafe_target");
    assert.equal(fs.readFileSync(outside, "utf8"), "keep");
  } catch (error) {
    if (!error || (error.code !== "EPERM" && error.code !== "EACCES")) throw error;
  }
  fs.rmSync(root, { recursive: true, force: true });
}

// It runs at load, outside every conditional, and may not be part of any hashed file set.
assert.match(ingress, /\nensureHologramLogoFile\(\);\n/);
assert.doesNotMatch(
  server.slice(server.indexOf("INTEGRITY_CHECK_FILES"), server.indexOf("INTEGRITY_CHECK_FILES") + 800),
  /logo\.png/,
  "the logo is never part of the integrity set",
);
assert.doesNotMatch(
  server.slice(server.indexOf("local UPDATE_REQUIRED_FILES = {"), server.indexOf("local UPDATE_ALLOWED_FILES")),
  /logo\.png/,
  "the update bundle contract stays exactly the old file set",
);
assert.match(manifest, /'web\/logo\.png',/, "fresh installs still ship the file");

// Client: no texture from a missing or non-PNG file, so no blue box.
const create = client.slice(client.indexOf("function H.createTexture()"), client.indexOf("function H.isFiniteCoordinate("));
assert.match(create, /if H\.txd and H\.logoFileReady\(\) then/);
assert.match(create, /texture ~= nil and texture ~= 0 and texture ~= false/);
const ready = client.slice(client.indexOf("function H.logoFileReady()"), client.indexOf("function H.isFiniteCoordinate("));
assert.match(ready, /LoadResourceFile, ownName, 'web\/logo\.png'/);
assert.match(ready, /Trusted\.string\.sub\(content, 1, 4\) == '\\137PNG'/);
assert.match(client, /function H\.drawLogo\([^)]*\)\s*if not H\.texture then return end/);

console.log("Hologram logo: PASS");
