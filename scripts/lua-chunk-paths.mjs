// Where the two assembled Lua chunks live, for everything that reads them.
//
// They are generated from Wails/main/** and deliberately do NOT exist in the source tree: a
// committed copy made every detection commit carry its own diff twice, once in the part and once
// in the 900 KB chunk.
//
// They are assembled into dist/lua/ and NOT into dist/Wails/. That distinction is load-bearing:
// a test run assembles the chunks, and if it wrote them into a previously completed dist/Wails it
// would leave freshly assembled Lua beside the *old* obfuscated JS from that earlier build - a
// mixed artifact that still looks deployable. dist/lua/ is flat, carries no fxmanifest.lua and
// therefore cannot be mistaken for a resource folder. build-resource.mjs copies these two files
// into dist/Wails at their real artifact paths as an explicit build step.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ASSEMBLED_DIR = path.join(REPO, "dist", "lua");

// artifactRel is the path inside the shipped resource. It is fixed by server.lua's own integrity
// list, the update allowlist, ALLOWED_CLIENT_SCRIPTS, the Panel's publishRelease bundle,
// ingress-api's anti-crack check and the signature over the VersionBundle - it is not a naming
// choice and must not be changed.
export const LUA_CHUNKS = [
  { key: "stuff/client/client.lua", artifactRel: path.join("stuff", "client", "client.lua"), file: "client.lua" },
  { key: "stuff/server/server.lua", artifactRel: path.join("stuff", "server", "server.lua"), file: "server.lua" },
];

export function assembledPathFor(key) {
  const chunk = LUA_CHUNKS.find((c) => c.key === key);
  if (!chunk) throw new Error(`unknown Lua chunk: ${key}`);
  return path.join(ASSEMBLED_DIR, chunk.file);
}

export const CLIENT_CHUNK = assembledPathFor("stuff/client/client.lua");
export const SERVER_CHUNK = assembledPathFor("stuff/server/server.lua");

// Reading a chunk that was never assembled is the one new failure mode this layout introduces, so
// say plainly what to run instead of surfacing a bare ENOENT from somewhere deep in a test.
export function readChunk(absolutePath) {
  if (!fs.existsSync(absolutePath)) {
    throw new Error(
      `${path.relative(REPO, absolutePath)} has not been assembled yet.\n`
      + `The Lua chunks are generated from Wails/main/** and are not committed.\n`
      + `Run: npm run build:lua`,
    );
  }
  return fs.readFileSync(absolutePath, "utf8");
}

export const readClientChunk = () => readChunk(CLIENT_CHUNK);
export const readServerChunk = () => readChunk(SERVER_CHUNK);
