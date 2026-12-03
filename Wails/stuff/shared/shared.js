"use strict";

const INSTALLER_ARGUMENT = "--wails-install";
const MANAGED_BLOCK_START = "-- Wails shared integration (managed)";
const MANAGED_BLOCK_END = "-- /Wails shared integration";
const INSTALL_MARKER = "6";
// txAdmin's monitor only gets shared.lua as a client script, marked with its own value: every
// trust decision keyed on marker "6" (event bridge, observations, cross-resource local events)
// therefore excludes it by construction, and only the injection/thread/executor guards accept it.
const GUARD_MARKER = "guard";
// Read by shared.lua and server.lua: the resource's script files are escrow ciphertext.
const ESCROW_MARKER_KEY = "wails_shared_escrow";
const GUARD_ONLY_RESOURCE = "monitor";
const SHARED_LUA_PATH = "@Wails/stuff/shared/shared.lua";
const SHARED_JS_PATH = "@Wails/stuff/shared/shared.js";
const CLIENTLOADER_BLOCK_START = "-- Wails auto clientloader (managed)";
const CLIENTLOADER_BLOCK_END = "-- /Wails auto clientloader";
const CLIENTLOADER_MARKER = "1";
const CLIENTLOADER_PATH = "@Wails/stuff/clientloader/clientloader.lua";
const CLIENTLOADER_STATE_FILE = ".wails-clientloader-state.json";
const CLIENTLOADER_STATE_VERSION = 1;
// txAdmin's monitor resource must remain byte-identical to the artifact copy. Every other eligible
// resource keeps the shared whitelist hook, matching the working Randale installer. Cfx/ESX
// bootstrap resources are excluded only from the separate Beta Clientloader below, so their native
// script ownership/order stays intact without removing them from whitelist coverage.
const HARD_IGNORED_RESOURCES = new Set(["monitor"]);
const AUTO_CLIENTLOADER_IGNORED_RESOURCES = new Set([
  ...HARD_IGNORED_RESOURCES,
  "mapmanager",
  "spawnmanager",
  "basic-gamemode",
  "fivem",
  "hardcap",
  "sessionmanager",
  "chat",
  "baseevents",
  "rconlog",
  "runcode",
]);
// Only structural exclusions remain here. monitor must stay byte-identical to the txAdmin artifact,
// and the Cfx bootstrap chain owns the session the loader needs before it can run at all. Framework
// cores are no longer listed by name: they are excluded by the derived cross-reference rule further
// below, which also covers ox_lib, oxmysql and any future shim provider.
const MAX_INSTALLER_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_COVERAGE_RESOURCES = 2048;
const MAX_RESOURCE_SOURCE_FILES = 4096;
const MAX_RESOURCE_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_EVENT_CALLS_PER_RESOURCE = 128;
const MAX_RPC_CALLS_PER_RESOURCE = 64;
const MAX_COVERAGE_EVENT_CALL_RECORDS = 512;
const MAX_COVERAGE_RPC_CALL_RECORDS = 512;
const TRUSTED_EMBEDDED_OXMYSQL_SHA256 = new Set([
  "d2c43b0b7d0d4778d2b24a9b81f2892bdca2a598aa83aaeca77258e97e6492e6",
]);

function isInstallerChild() {
  return typeof process === "object"
    && process !== null
    && Array.isArray(process.argv)
    && process.argv.includes(INSTALLER_ARGUMENT);
}

function normalizeInstallerResourceName(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(value) ? value : null;
}

function normalizeScriptReference(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 1024) return null;
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//, "");
  if (normalized.startsWith("@") || normalized.startsWith("/") || normalized.includes("\0")
      || normalized.split("/").includes("..") || /^[A-Za-z]:/.test(normalized)) return null;
  return normalized;
}

function scriptReferenceMatches(reference, relativePath) {
  const normalized = normalizeScriptReference(reference);
  if (!normalized) return false;
  const escaped = normalized.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("**", "\0")
    .replaceAll("*", "[^/]*")
    .replaceAll("\0", ".*");
  return new RegExp(`^${escaped}$`, "i").test(relativePath);
}

function collectResourceSourceFiles(nodeFs, nodePath, resourcePath) {
  const files = [];
  const stack = [resourcePath];
  let totalBytes = 0;
  let truncated = false;
  while (stack.length > 0) {
    const directory = stack.pop();
    let entries;
    try { entries = nodeFs.readdirSync(directory, { withFileTypes: true }); }
    catch (_) { truncated = true; continue; }
    for (const entry of entries) {
      if (files.length >= MAX_RESOURCE_SOURCE_FILES || totalBytes >= MAX_RESOURCE_SOURCE_BYTES) {
        truncated = true;
        break;
      }
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".cache"
          || entry.name.startsWith(".wails-shared-")) continue;
      const fullPath = nodePath.join(directory, entry.name);
      if (entry.isSymbolicLink()) { truncated = true; continue; }
      if (entry.isDirectory()) { stack.push(fullPath); continue; }
      if (!entry.isFile() || !/\.(?:lua|js|mjs|cjs)$/i.test(entry.name)) continue;
      let stat;
      try { stat = nodeFs.statSync(fullPath); } catch (_) { truncated = true; continue; }
      if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > 2 * 1024 * 1024
          || totalBytes + stat.size > MAX_RESOURCE_SOURCE_BYTES) {
        truncated = true;
        continue;
      }
      const relative = nodePath.relative(resourcePath, fullPath).replaceAll("\\", "/");
      if (!relative || relative.startsWith("../") || nodePath.isAbsolute(relative)) {
        truncated = true;
        continue;
      }
      files.push({ fullPath, relative, size: stat.size });
      totalBytes += stat.size;
    }
  }
  files.sort((left, right) => left.relative.localeCompare(right.relative));
  return { files, truncated };
}

function sourceLineAt(source, index) {
  let line = 1;
  for (let offset = 0; offset < index; offset += 1) if (source.charCodeAt(offset) === 10) line += 1;
  return line;
}

function collectLiteralCalls(source, file, runtime, patterns, maximum) {
  const calls = [];
  const seen = new Set();
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const name = match[3];
      if (typeof name !== "string" || name.length < 1 || name.length > 160 || /[\0\r\n]/.test(name)) continue;
      const line = sourceLineAt(source, match.index);
      const key = `${runtime}\0${file}\0${line}\0${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (calls.length < maximum) calls.push({ name, runtime, file, line });
    }
  }
  return calls;
}

function countCallSites(source, pattern) {
  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.exec(source) !== null && count < 4096) count += 1;
  return count;
}

function trustedMysqlProviderReference(scripts) {
  const shared = Array.isArray(scripts.shared) ? scripts.shared : [];
  for (const reference of shared) {
    if (typeof reference !== "string") continue;
    const lower = reference.replaceAll("\\", "/").toLowerCase();
    if (lower === SHARED_JS_PATH.toLowerCase() || lower === SHARED_LUA_PATH.toLowerCase()) continue;
    if (/\.(?:js|mjs|cjs)$/i.test(lower) || lower.includes("*")) return null;
  }
  const server = Array.isArray(scripts.server) ? scripts.server : [];
  for (const reference of server) {
    const normalized = normalizeScriptReference(reference);
    if (!normalized) {
      if (typeof reference === "string" && /\.(?:js|mjs|cjs)$/i.test(reference)) return null;
      continue;
    }
    if (normalized.includes("*")) return null;
    if (/\.(?:js|mjs|cjs)$/i.test(normalized)) return normalized;
  }
  return null;
}

function isKnownMysqlProviderBytes(nodeCrypto, bytes, trustedHashes = TRUSTED_EMBEDDED_OXMYSQL_SHA256) {
  if (!bytes || typeof bytes.length !== "number" || bytes.length < 1 || bytes.length > 2 * 1024 * 1024) {
    return false;
  }
  return trustedHashes.has(nodeCrypto.createHash("sha256").update(bytes).digest("hex"));
}

function scanResourceSecurityInventory(nodeFs, nodePath, nodeCrypto, resource, resourcePath, manifestPath, manifestSource) {
  const collected = collectResourceSourceFiles(nodeFs, nodePath, resourcePath);
  const scripts = resource.scripts && typeof resource.scripts === "object" ? resource.scripts : {};
  const clientReferences = [...(Array.isArray(scripts.client) ? scripts.client : []),
    ...(Array.isArray(scripts.shared) ? scripts.shared : [])];
  const serverReferences = [...(Array.isArray(scripts.server) ? scripts.server : []),
    ...(Array.isArray(scripts.shared) ? scripts.shared : [])];
  const hash = nodeCrypto.createHash("sha256");
  const outgoing = [];
  const handlers = [];
  const rpcOutgoing = [];
  const rpcHandlers = [];
  let dynamicOutgoing = 0;
  let dynamicHandlers = 0;
  let truncated = collected.truncated;
  let mysqlProvider = false;
  const mysqlProviderReference = trustedMysqlProviderReference(scripts);

  // Cross-resource script references execute in this resource's VM, but their bodies live outside
  // the bounded resource root scanned below. Keep their runtime lane instrumented while marking the
  // corresponding route side dynamic, so the server selects compatibility adjudication instead of
  // pretending that every possible callsite is in the strict catalog.
  dynamicOutgoing += clientReferences.filter((reference) =>
    typeof reference === "string" && reference.replaceAll("\\", "/").startsWith("@")
      && !reference.replaceAll("\\", "/").toLowerCase().startsWith("@wails/stuff/")).length;
  dynamicHandlers += serverReferences.filter((reference) =>
    typeof reference === "string" && reference.replaceAll("\\", "/").startsWith("@")
      && !reference.replaceAll("\\", "/").toLowerCase().startsWith("@wails/stuff/")).length;

  const luaOutgoingPatterns = [/(TriggerServerEvent|TriggerLatentServerEvent)\s*\(\s*(['"])([^'"]+)\2/g];
  const jsOutgoingPatterns = [/(emitNet|TriggerServerEvent|TriggerLatentServerEvent)\s*\(\s*(['"`])([^'"`$]+)\2/g];
  const luaHandlerPatterns = [/(RegisterNetEvent|RegisterServerEvent)\s*\(\s*(['"])([^'"]+)\2/g];
  const jsHandlerPatterns = [/(onNet|RegisterNetEvent|RegisterServerEvent)\s*\(\s*(['"`])([^'"`$]+)\2/g];
  const luaRpcOutgoingPatterns = [/(TriggerServerCallback|TriggerCallback)\s*\(\s*(['"])([^'"]+)\2/g];
  const jsRpcOutgoingPatterns = [/(triggerServerCallback|triggerCallback|TriggerCallback)\s*\(\s*(['"`])([^'"`$]+)\2/g];
  const luaRpcHandlerPatterns = [/(RegisterServerCallback|CreateCallback)\s*\(\s*(['"])([^'"]+)\2/g];
  const jsRpcHandlerPatterns = [/(registerServerCallback|createCallback|RegisterServerCallback|CreateCallback)\s*\(\s*(['"`])([^'"`$]+)\2/g];
  const outgoingAny = /\b(?:TriggerServerEvent|TriggerLatentServerEvent|emitNet)\s*\(/g;
  const handlerAny = /\b(?:RegisterNetEvent|RegisterServerEvent|onNet)\s*\(/g;
  const outgoingReferenceAny = /\b(?:TriggerServerEvent|TriggerLatentServerEvent|emitNet)\b/g;
  const handlerReferenceAny = /\b(?:RegisterNetEvent|RegisterServerEvent|onNet)\b/g;
  const rpcOutgoingAny = /\b(?:TriggerServerCallback|TriggerCallback|triggerServerCallback|triggerCallback)\s*\(/g;
  const rpcOutgoingReferenceAny = /\b(?:TriggerServerCallback|TriggerCallback|triggerServerCallback|triggerCallback)\b/g;
  const rpcHandlerAny = /\b(?:RegisterServerCallback|CreateCallback|registerServerCallback|createCallback)\s*\(/g;
  const rpcHandlerReferenceAny = /\b(?:RegisterServerCallback|CreateCallback|registerServerCallback|createCallback)\b/g;
  const luaRuntimeLoaderAny = /\b(?:require|dofile|loadfile|load)\s*\(/g;
  // A resource's own loader that runs code under a single-@ chunk name of its own ("@core/x.lua")
  // instead of "@@clientloader: <path>": shared.lua cannot tie those frames to a declared file.
  const ownChunkLoader = /\bload(?:string)?\s*\(\s*[^,()]+,\s*\(?\s*["']@(?!@)/;
  let customLoader = false;
  const jsRuntimeLoaderAny = /\b(?:require|import)\s*\(|\bimport\s+(?:[^;\r\n]+?\s+from\s+)?['"`]/g;

  for (const file of collected.files) {
    const inClient = clientReferences.some((reference) => scriptReferenceMatches(reference, file.relative));
    const inServer = serverReferences.some((reference) => scriptReferenceMatches(reference, file.relative));
    if (!inClient && !inServer) continue;
    let source;
    let sourceBytes;
    try {
      sourceBytes = nodeFs.readFileSync(file.fullPath);
      source = sourceBytes.toString("utf8");
    }
    catch (_) { truncated = true; continue; }
    if (inServer && mysqlProviderReference
        && scriptReferenceMatches(mysqlProviderReference, file.relative)
        && isKnownMysqlProviderBytes(nodeCrypto, sourceBytes)) {
      mysqlProvider = true;
    }
    hash.update(file.relative).update("\0").update(source).update("\0");
    // Escrow ciphertext (FXAP header) has no readable call site. The resource is marked dynamic by
    // the installer; its readable files (escrow_ignore) are scanned like any other.
    if (sourceBytes.length >= 4 && sourceBytes.subarray(0, 4).toString("latin1") === "FXAP") continue;
    const runtime = file.relative.toLowerCase().endsWith(".lua") ? "lua" : "js";
    if (inClient) {
      if (runtime === "lua" && !customLoader && ownChunkLoader.test(source)) customLoader = true;
      const outgoingCallsites = countCallSites(source, outgoingAny);
      const eventCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaOutgoingPatterns : jsOutgoingPatterns,
        MAX_EVENT_CALLS_PER_RESOURCE - outgoing.length);
      outgoing.push(...eventCalls);
      dynamicOutgoing += Math.max(0, outgoingCallsites - eventCalls.length);
      dynamicOutgoing += Math.max(0, countCallSites(source, outgoingReferenceAny) - outgoingCallsites);
      dynamicOutgoing += countCallSites(source, runtime === "lua" ? luaRuntimeLoaderAny : jsRuntimeLoaderAny);
      const rpcCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaRpcOutgoingPatterns : jsRpcOutgoingPatterns,
        MAX_RPC_CALLS_PER_RESOURCE - rpcOutgoing.length);
      rpcOutgoing.push(...rpcCalls);
      const rpcCallsites = countCallSites(source, rpcOutgoingAny);
      dynamicOutgoing += Math.max(0, rpcCallsites - rpcCalls.length);
      dynamicOutgoing += Math.max(0,
        countCallSites(source, rpcOutgoingReferenceAny) - rpcCallsites);
    }
    if (inServer) {
      const handlerCallsites = countCallSites(source, handlerAny);
      const eventCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaHandlerPatterns : jsHandlerPatterns,
        MAX_EVENT_CALLS_PER_RESOURCE - handlers.length);
      handlers.push(...eventCalls);
      dynamicHandlers += Math.max(0, handlerCallsites - eventCalls.length);
      dynamicHandlers += Math.max(0, countCallSites(source, handlerReferenceAny) - handlerCallsites);
      dynamicHandlers += countCallSites(source, runtime === "lua" ? luaRuntimeLoaderAny : jsRuntimeLoaderAny);
      const rpcCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaRpcHandlerPatterns : jsRpcHandlerPatterns,
        MAX_RPC_CALLS_PER_RESOURCE - rpcHandlers.length);
      rpcHandlers.push(...rpcCalls);
      const rpcCallsites = countCallSites(source, rpcHandlerAny);
      dynamicHandlers += Math.max(0, rpcCallsites - rpcCalls.length);
      dynamicHandlers += Math.max(0,
        countCallSites(source, rpcHandlerReferenceAny) - rpcCallsites);
    }
    if (outgoing.length >= MAX_EVENT_CALLS_PER_RESOURCE || handlers.length >= MAX_EVENT_CALLS_PER_RESOURCE
        || rpcOutgoing.length >= MAX_RPC_CALLS_PER_RESOURCE || rpcHandlers.length >= MAX_RPC_CALLS_PER_RESOURCE) {
      truncated = true;
    }
  }
  const inventoryManifest = typeof manifestSource === "string"
    ? manifestSource
    : nodeFs.readFileSync(manifestPath, "utf8");
  hash.update(removeAutoClientLoaderBlock(removeManagedManifestEntries(inventoryManifest).content));
  return {
    sourceHash: hash.digest("hex"), outgoing, handlers, rpcOutgoing, rpcHandlers,
    dynamicOutgoing: Math.min(4096, dynamicOutgoing),
    dynamicHandlers: Math.min(4096, dynamicHandlers),
    truncated, mysqlProvider, sourceFiles: collected.files, customLoader,
  };
}

function removeManagedManifestEntries(source) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  let cleaned = source.replace(
    /(?:^|\r?\n)-- Wails shared integration \(managed\)\r?\n[\s\S]*?-- \/Wails shared integration(?:\r?\n|$)/g,
    newline,
  );
  const managedPath = /@Wails\/stuff\/(?:shared\/shared\.(?:lua|js)|include\.lua|wails\.(?:lua|js)|client\/include\.lua|server\/include\.lua)/i;
  cleaned = cleaned
    .split(/\r?\n/)
    .filter((line) => !managedPath.test(line)
      && !/^\s*wails_(?:shared_integration|shared_escrow|clientloader_compat)\s+['"][^'"]*['"]\s*,?\s*$/i.test(line))
    .join(newline);
  cleaned = cleaned.replace(new RegExp(`${newline}{3,}`, "g"), `${newline}${newline}`);
  return { content: cleaned.replace(/^\s*(?:\r?\n)+/, ""), newline };
}

function emptyManagedRuntimePlan() {
  return { clientLua: false, clientJs: false, serverLua: false, serverJs: false };
}

function managedRuntimePlanHasScripts(plan) {
  return plan.clientLua || plan.clientJs || plan.serverLua || plan.serverJs;
}

function scriptReferenceRuntimeInfo(reference, sourceFiles) {
  if (typeof reference !== "string") return { runtimes: [], complete: false };
  const lower = reference.replaceAll("\\", "/").toLowerCase();
  // Runtime metadata on the following boot contains Wails's own managed entries. They describe
  // the previous injection, not the target resource, and must never make both lanes sticky.
  if (lower.startsWith("@wails/stuff/")) return { runtimes: [], complete: true };
  const runtimes = new Set();
  if (lower.endsWith(".lua") || lower.includes(".lua*")) runtimes.add("lua");
  if (/\.(?:js|mjs|cjs)$/.test(lower) || /\.(?:js|mjs|cjs)\*/.test(lower)) runtimes.add("js");
  const runtimeReference = runtimes.size > 0 || lower.includes("*");
  if (!runtimeReference) return { runtimes: [], complete: true };
  // A cross-resource reference still declares its lane/runtime exactly. Its source body is marked
  // dynamic by the inventory scanner, so it can use compatibility adjudication without forcing the
  // hook into the wrong VM or dropping the resource entirely.
  if (lower.startsWith("@")) {
    return { runtimes: [...runtimes], complete: runtimes.size > 0 && !lower.includes("*") };
  }

  const normalized = normalizeScriptReference(reference);
  const matchedRuntimes = new Set();
  let matched = false;
  if (normalized && Array.isArray(sourceFiles)) {
    for (const file of sourceFiles) {
      if (!scriptReferenceMatches(normalized, file.relative)) continue;
      matched = true;
      const fileLower = file.relative.toLowerCase();
      if (fileLower.endsWith(".lua")) matchedRuntimes.add("lua");
      else if (/\.(?:js|mjs|cjs)$/.test(fileLower)) matchedRuntimes.add("js");
    }
  }
  return {
    runtimes: matchedRuntimes.size > 0 ? [...matchedRuntimes] : [...runtimes],
    complete: matched && matchedRuntimes.size > 0,
  };
}

function buildManagedRuntimePlan(resource, sourceFiles, enabled) {
  const plan = emptyManagedRuntimePlan();
  if (!enabled) return { plan, complete: true };
  const scripts = resource && resource.scripts && typeof resource.scripts === "object"
    ? resource.scripts
    : null;
  if (!scripts) return { plan, complete: false };
  let sawTargetReference = false;
  let complete = true;
  for (const lane of ["client", "server", "shared"]) {
    const references = Array.isArray(scripts[lane]) ? scripts[lane] : [];
    for (const reference of references) {
      const info = scriptReferenceRuntimeInfo(reference, sourceFiles);
      if (!info.complete) complete = false;
      if (info.runtimes.length === 0) continue;
      sawTargetReference = true;
      for (const runtime of info.runtimes) {
        if (lane === "client" || lane === "shared") {
          plan[`client${runtime === "lua" ? "Lua" : "Js"}`] = true;
        }
        if (lane === "server" || lane === "shared") {
          plan[`server${runtime === "lua" ? "Lua" : "Js"}`] = true;
        }
      }
    }
  }
  if (!sawTargetReference && (resource.hasLua === true || resource.hasJs === true)) {
    complete = false;
  }
  return { plan, complete };
}

// No `dependency 'Wails'`: shared.lua and shared.js wait for Wails at runtime on both sides, and a
// dependency only made every earlier resource start Wails ahead of server.cfg.
function buildManagedManifest(source, plan, marker = INSTALL_MARKER, escrowed = false) {
  const { content, newline } = removeManagedManifestEntries(source);
  if (!managedRuntimePlanHasScripts(plan)) return content;
  const lines = [
    MANAGED_BLOCK_START,
    `wails_shared_integration '${marker}'`,
  ];
  if (escrowed) lines.push(`${ESCROW_MARKER_KEY} '1'`);
  if (plan.clientLua) lines.push(`client_script '${SHARED_LUA_PATH}'`);
  if (plan.clientJs) lines.push(`client_script '${SHARED_JS_PATH}'`);
  if (plan.serverLua) lines.push(`server_script '${SHARED_LUA_PATH}'`);
  if (plan.serverJs) lines.push(`server_script '${SHARED_JS_PATH}'`);
  lines.push(MANAGED_BLOCK_END, "");
  return `${lines.join(newline)}${content}`;
}

function sha256Text(nodeCrypto, value) {
  return nodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function skipLuaLongBracket(source, index) {
  if (source[index] !== "[") return null;
  let cursor = index + 1;
  while (source[cursor] === "=") cursor += 1;
  if (source[cursor] !== "[") return null;
  const equals = cursor - index - 1;
  const close = `]${"=".repeat(equals)}]`;
  const end = source.indexOf(close, cursor + 1);
  return end === -1 ? source.length : end + close.length;
}

function skipLuaTrivia(source, index) {
  let cursor = index;
  while (cursor < source.length) {
    if (/\s/.test(source[cursor])) { cursor += 1; continue; }
    if (source[cursor] === "-" && source[cursor + 1] === "-") {
      const longEnd = skipLuaLongBracket(source, cursor + 2);
      if (longEnd !== null) { cursor = longEnd; continue; }
      const newline = source.indexOf("\n", cursor + 2);
      cursor = newline === -1 ? source.length : newline + 1;
      continue;
    }
    break;
  }
  return cursor;
}

function parseLuaQuotedString(source, index) {
  const quote = source[index];
  if (quote !== "'" && quote !== '"') return null;
  let cursor = index + 1;
  let value = "";
  while (cursor < source.length) {
    const character = source[cursor];
    if (character === quote) return { value, end: cursor + 1 };
    if (character === "\\") {
      cursor += 1;
      if (cursor >= source.length) return null;
      const escaped = source[cursor];
      const mapped = { n: "\n", r: "\r", t: "\t", "\\": "\\", "'": "'", '"': '"' }[escaped];
      value += mapped === undefined ? escaped : mapped;
      cursor += 1;
      continue;
    }
    if (character === "\r" || character === "\n") return null;
    value += character;
    cursor += 1;
  }
  return null;
}

function parseStaticManifestValue(source, index) {
  let cursor = skipLuaTrivia(source, index);
  let parenthesized = false;
  if (source[cursor] === "(") {
    parenthesized = true;
    cursor = skipLuaTrivia(source, cursor + 1);
  }
  const single = parseLuaQuotedString(source, cursor);
  let values;
  if (single) {
    values = [single.value];
    cursor = single.end;
  } else if (source[cursor] === "{") {
    values = [];
    cursor += 1;
    while (cursor < source.length) {
      cursor = skipLuaTrivia(source, cursor);
      if (source[cursor] === "}") { cursor += 1; break; }
      const parsed = parseLuaQuotedString(source, cursor);
      if (!parsed) return null;
      values.push(parsed.value);
      cursor = skipLuaTrivia(source, parsed.end);
      if (source[cursor] === "," || source[cursor] === ";") cursor += 1;
      else if (source[cursor] !== "}") return null;
    }
    if (source[cursor - 1] !== "}") return null;
  } else {
    return null;
  }
  if (parenthesized) {
    cursor = skipLuaTrivia(source, cursor);
    if (source[cursor] !== ")") return null;
    cursor += 1;
  }
  let separator = cursor;
  while (source[separator] === " " || source[separator] === "\t") separator += 1;
  if (source[separator] === "," || source[separator] === ";") cursor = separator + 1;
  return { values, end: cursor };
}

function scanStaticManifestDeclarations(source, names) {
  const declarations = [];
  let cursor = 0;
  while (cursor < source.length) {
    const character = source[cursor];
    if (character === "'" || character === '"') {
      const parsed = parseLuaQuotedString(source, cursor);
      cursor = parsed ? parsed.end : source.length;
      continue;
    }
    if (character === "[") {
      const longEnd = skipLuaLongBracket(source, cursor);
      if (longEnd !== null) { cursor = longEnd; continue; }
    }
    if (character === "-" && source[cursor + 1] === "-") {
      cursor = skipLuaTrivia(source, cursor);
      continue;
    }
    if (/[A-Za-z_]/.test(character)) {
      let end = cursor + 1;
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end += 1;
      const name = source.slice(cursor, end);
      if (names.has(name)) {
        const parsed = parseStaticManifestValue(source, end);
        if (!parsed) return { declarations, dynamic: true, dynamicName: name };
        declarations.push({ name, start: cursor, end: parsed.end, values: parsed.values });
        cursor = parsed.end;
        continue;
      }
      cursor = end;
      continue;
    }
    cursor += 1;
  }
  return { declarations, dynamic: false };
}

function resourceScriptsFromBaseManifest(resource, source) {
  const scripts = { client: [], server: [], shared: [] };
  let complete = true;
  const seen = { client: new Set(), server: new Set(), shared: new Set() };
  const add = (lane, value) => {
    if (typeof value !== "string" || value.length < 1 || value.length > 1024) return;
    if (value.replaceAll("\\", "/").toLowerCase().startsWith("@wails/stuff/")) return;
    if (seen[lane].has(value)) return;
    seen[lane].add(value);
    scripts[lane].push(value);
  };
  const liveScripts = resource && resource.scripts && typeof resource.scripts === "object"
    ? resource.scripts
    : {};
  for (const lane of ["client", "server", "shared"]) {
    for (const value of Array.isArray(liveScripts[lane]) ? liveScripts[lane] : []) add(lane, value);
  }
  for (const [lane, names] of [
    ["client", new Set(["client_script", "client_scripts"])],
    ["server", new Set(["server_script", "server_scripts"])],
    ["shared", new Set(["shared_script", "shared_scripts"])],
  ]) {
    const scan = scanStaticManifestDeclarations(source, names);
    if (scan.dynamic) complete = false;
    for (const declaration of scan.declarations) {
      for (const value of declaration.values) add(lane, value);
    }
  }
  return { resource: { ...resource, scripts }, complete };
}

function quoteManifestValue(value) {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function manifestListDeclaration(name, values, newline) {
  if (values.length === 0) return "";
  return [
    `${name} {`,
    ...values.map((value) => `    ${quoteManifestValue(value)},`),
    `}`,
    "",
  ].join(newline);
}

function replaceStaticManifestDeclarations(source, scan, replacement) {
  if (scan.dynamic || scan.declarations.length === 0) return null;
  let output = "";
  let cursor = 0;
  let inserted = false;
  for (const declaration of scan.declarations) {
    output += source.slice(cursor, declaration.start);
    if (!inserted) {
      output += replacement;
      inserted = true;
    }
    cursor = declaration.end;
  }
  output += source.slice(cursor);
  return output;
}

function removeAutoClientLoaderBlock(source) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  return source.replace(
    /(?:^|\r?\n)-- Wails auto clientloader \(managed\)\r?\n[\s\S]*?-- \/Wails auto clientloader(?:\r?\n|$)/g,
    newline,
  ).replace(/^\s*(?:\r?\n)+/, "");
}

function buildAutoClientLoaderBlock(entries, newline, nuiCallbacks = []) {
  return [
    CLIENTLOADER_BLOCK_START,
    `wails_auto_clientloader '${CLIENTLOADER_MARKER}'`,
    `client_script '${CLIENTLOADER_PATH}'`,
    manifestListDeclaration("clientloader", entries, newline).trimEnd(),
    ...(nuiCallbacks.length > 0 ? [manifestListDeclaration("clientloader_nui", nuiCallbacks, newline).trimEnd()] : []),
    CLIENTLOADER_BLOCK_END,
    "",
  ].join(newline);
}

// The NUI page of a converted resource loads long before its client scripts arrive, so a page that
// announces itself once on load (esx_identity's `ready`) reaches no callback. shared.lua holds the
// requests for these literal callback names until the delivered script registers them.
const CLIENTLOADER_NUI_CALLBACK_PATTERN = /\bRegister(?:NUI|Nui)Callback\s*\(\s*(["'])([A-Za-z0-9_:.\/-]{1,64})\1/g;
function collectNuiCallbackNames(nodeFs, nodePath, resourcePath, files) {
  const names = new Set();
  for (const file of files) {
    const filePath = nodePath.join(resourcePath, file);
    if (nodeFs.statSync(filePath).size > 4 * 1024 * 1024) continue;
    const source = nodeFs.readFileSync(filePath, "utf8");
    for (const match of source.matchAll(CLIENTLOADER_NUI_CALLBACK_PATTERN)) names.add(match[2]);
  }
  return [...names].sort().slice(0, 64);
}

function expandLuaClientReferences(nodeFs, nodePath, resourcePath, references) {
  const collected = collectResourceSourceFiles(nodeFs, nodePath, resourcePath);
  const luaFiles = collected.files.filter((file) => file.relative.toLowerCase().endsWith(".lua"));
  const converted = [];
  const remaining = [];
  for (const reference of references) {
    const normalized = normalizeScriptReference(reference);
    if (!normalized || normalized.startsWith("@")) {
      remaining.push(reference);
      continue;
    }
    const lower = normalized.toLowerCase();
    const luaReference = lower.endsWith(".lua") || (normalized.includes("*") && lower.includes(".lua"));
    if (!luaReference) {
      remaining.push(reference);
      continue;
    }
    const matches = normalized.includes("*")
      ? luaFiles.filter((file) => scriptReferenceMatches(normalized, file.relative)).map((file) => file.relative)
      : nodeFs.existsSync(nodePath.join(resourcePath, normalized)) ? [normalized] : [];
    if (matches.length === 0) throw new Error("auto_clientloader_lua_reference_unresolved");
    for (const file of matches) {
      converted.push(file);
    }
  }
  return { converted, remaining };
}

function buildGenericAutoClientLoader(nodeFs, nodePath, source, resourcePath) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const clientScan = scanStaticManifestDeclarations(source, new Set(["client_script", "client_scripts"]));
  if (clientScan.dynamic) throw new Error("auto_clientloader_dynamic_client_scripts");
  if (clientScan.declarations.length === 0) return { content: source, entries: [], changed: false };
  const references = clientScan.declarations.flatMap((entry) => entry.values);
  const expanded = expandLuaClientReferences(nodeFs, nodePath, resourcePath, references);
  if (expanded.converted.length === 0) return { content: source, entries: [], changed: false };
  const replacement = manifestListDeclaration("client_scripts", expanded.remaining, newline);
  const withoutClientDeclarations = replaceStaticManifestDeclarations(source, clientScan, replacement);
  if (withoutClientDeclarations === null) throw new Error("auto_clientloader_manifest_rewrite_failed");
  const block = buildAutoClientLoaderBlock(
    expanded.converted,
    newline,
    collectNuiCallbackNames(nodeFs, nodePath, resourcePath, expanded.converted),
  );
  return { content: `${block}${removeAutoClientLoaderBlock(withoutClientDeclarations)}`, entries: expanded.converted, changed: true };
}

function readClientLoaderState(nodeFs, nodeCrypto, statePath, manifestName) {
  if (!nodeFs.existsSync(statePath)) return null;
  const raw = nodeFs.readFileSync(statePath, "utf8");
  if (Buffer.byteLength(raw, "utf8") > 4 * 1024 * 1024) throw new Error("auto_clientloader_state_too_large");
  let state;
  try { state = JSON.parse(raw); } catch (_) { throw new Error("auto_clientloader_state_invalid"); }
  if (!state || state.version !== CLIENTLOADER_STATE_VERSION || state.manifest !== manifestName
      || typeof state.originalBase64 !== "string" || typeof state.originalSha256 !== "string"
      || typeof state.installedSha256 !== "string" || !/^[0-9a-f]{64}$/.test(state.originalSha256)
      || !/^[0-9a-f]{64}$/.test(state.installedSha256)
      || (state.previousSha256 !== undefined && !/^[0-9a-f]{64}$/.test(state.previousSha256))) {
    throw new Error("auto_clientloader_state_invalid");
  }
  const original = Buffer.from(state.originalBase64, "base64").toString("utf8");
  if (Buffer.from(original, "utf8").toString("base64") !== state.originalBase64
      || sha256Text(nodeCrypto, original) !== state.originalSha256) {
    throw new Error("auto_clientloader_state_invalid");
  }
  return { ...state, original, raw };
}

function hasAutoClientLoaderTrace(manifest) {
  return manifest.includes(CLIENTLOADER_BLOCK_START)
    || /wails_auto_clientloader\s+['"]1['"]/i.test(manifest)
    || manifest.toLowerCase().includes(CLIENTLOADER_PATH.toLowerCase());
}

function writeClientLoaderState(nodeFs, statePath, state) {
  const tempPath = `${statePath}.stage-${process.pid}`;
  const content = JSON.stringify(state);
  nodeFs.writeFileSync(tempPath, content, "utf8");
  if (nodeFs.readFileSync(tempPath, "utf8") !== content) {
    nodeFs.rmSync(tempPath, { force: true });
    throw new Error("auto_clientloader_state_readback_failed");
  }
  nodeFs.renameSync(tempPath, statePath);
}

function replaceFileWithRollback(nodeFs, nodePath, manifestPath, content) {
  const tempPath = `${manifestPath}.wails-shared-stage-${process.pid}`;
  const backupPath = `${manifestPath}.wails-shared-backup-${process.pid}`;
  const mode = nodeFs.statSync(manifestPath).mode;
  nodeFs.writeFileSync(tempPath, content, { encoding: "utf8", mode });
  const readback = nodeFs.readFileSync(tempPath, "utf8");
  if (readback !== content) {
    nodeFs.rmSync(tempPath, { force: true });
    throw new Error("stage_readback_mismatch");
  }
  let originalMoved = false;
  try {
    nodeFs.renameSync(manifestPath, backupPath);
    originalMoved = true;
    nodeFs.renameSync(tempPath, manifestPath);
    if (nodeFs.readFileSync(manifestPath, "utf8") !== content) {
      throw new Error("activation_readback_mismatch");
    }
    nodeFs.rmSync(backupPath, { force: true });
  } catch (error) {
    nodeFs.rmSync(tempPath, { force: true });
    if (originalMoved) {
      nodeFs.rmSync(manifestPath, { force: true });
      nodeFs.renameSync(backupPath, manifestPath);
    }
    throw error;
  }
}

async function runInstaller(input) {
  const [{ default: nodeFs }, { default: nodePath }, nodeCrypto] = await Promise.all([
    import("node:fs"),
    import("node:path"),
    import("node:crypto"),
  ]);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_input");
  if (input.mode !== "install" && input.mode !== "uninstall") throw new Error("invalid_mode");
  if (typeof input.autoClientLoader !== "boolean") throw new Error("invalid_auto_clientloader_setting");
  const uninstall = input.mode === "uninstall";
  const autoClientLoaderEnabled = !uninstall && input.autoClientLoader === true;
  const ignored = Array.isArray(input.ignoredResources) ? input.ignoredResources : [];
  if (ignored.length > 256) throw new Error("ignored_resources_too_large");
  const ignoredResources = new Set();
  for (const value of ignored) {
    const name = normalizeInstallerResourceName(value);
    if (!name) throw new Error("invalid_ignored_resource");
    ignoredResources.add(name.toLowerCase());
  }
  const blacklisted = Array.isArray(input.clientLoaderBlacklist) ? input.clientLoaderBlacklist : [];
  if (blacklisted.length > 256) throw new Error("client_loader_blacklist_too_large");
  const clientLoaderBlacklist = new Set();
  for (const value of blacklisted) {
    const name = normalizeInstallerResourceName(value);
    if (!name) throw new Error("invalid_client_loader_blacklist");
    clientLoaderBlacklist.add(name.toLowerCase());
  }
  if (!Array.isArray(input.resources) || input.resources.length > 2048) {
    throw new Error("invalid_resource_inventory");
  }
  // Resources that were already running when Wails loaded (server.cfg order, or started as a
  // dependency) are never converted, and a stale conversion is restored. Without the snapshot the
  // order is unknown, so nothing may be converted at all.
  if (autoClientLoaderEnabled && !Array.isArray(input.startedBeforeWails)) {
    throw new Error("started_before_wails_unavailable");
  }
  const startedBeforeWailsInput = Array.isArray(input.startedBeforeWails) ? input.startedBeforeWails : [];
  if (startedBeforeWailsInput.length > 2048) throw new Error("started_before_wails_too_large");
  const startedBeforeWails = new Set();
  for (const value of startedBeforeWailsInput) {
    const name = normalizeInstallerResourceName(value);
    if (!name) throw new Error("invalid_started_before_wails");
    startedBeforeWails.add(name.toLowerCase());
  }

  const summary = {
    installed: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0, errors: [],
    clientLoader: {
      installed: 0, restored: 0, unchanged: 0, skipped: 0, warnings: [],
    },
    coverage: {
      version: 1,
      totals: { total: 0, instrumented: 0, ignored: 0, escrow: 0, unsupported: 0, failed: 0, dynamic: 0 },
      resources: [],
      truncated: false,
    },
  };
  let coverageEventCallRecords = 0;
  let coverageRpcCallRecords = 0;
  const pushCoverage = (entry) => {
    summary.coverage.totals.total += 1;
    if (entry.status === "instrumented") summary.coverage.totals.instrumented += 1;
    else if (entry.status === "ignored") summary.coverage.totals.ignored += 1;
    else if (entry.status === "escrow") summary.coverage.totals.escrow += 1;
    else if (entry.status === "unsupported" || entry.status === "uninstalled") summary.coverage.totals.unsupported += 1;
    else if (entry.status === "failed") summary.coverage.totals.failed += 1;
    if (entry.dynamicOutgoing > 0 || entry.dynamicHandlers > 0) summary.coverage.totals.dynamic += 1;
    if (summary.coverage.resources.length < MAX_COVERAGE_RESOURCES) {
      const bounded = {
        ...entry,
        clientLua: entry.clientLua === true,
        clientJs: entry.clientJs === true,
        serverLua: entry.serverLua === true,
        serverJs: entry.serverJs === true,
        trustedBootstrapIgnored: entry.trustedBootstrapIgnored === true,
      };
      // Preserve concrete callback names before generic event records when the global catalog is
      // bounded. RPCs receive an independent reserved budget so generic records from alphabetically
      // earlier resources cannot starve later ESX/QB callback handlers after client-ready.
      for (const field of ["rpcHandlers", "rpcOutgoing", "outgoing", "handlers"]) {
        const values = Array.isArray(entry[field]) ? entry[field] : [];
        const rpcField = field === "rpcHandlers" || field === "rpcOutgoing";
        const used = rpcField ? coverageRpcCallRecords : coverageEventCallRecords;
        const maximum = rpcField ? MAX_COVERAGE_RPC_CALL_RECORDS : MAX_COVERAGE_EVENT_CALL_RECORDS;
        const remaining = Math.max(0, maximum - used);
        bounded[field] = values.slice(0, remaining);
        if (rpcField) coverageRpcCallRecords += bounded[field].length;
        else coverageEventCallRecords += bounded[field].length;
        if (bounded[field].length !== values.length) bounded.truncated = true;
      }
      summary.coverage.resources.push(bounded);
    } else summary.coverage.truncated = true;
  };
  // Cfx resource enumeration order is not stable across boots. Process a normalized copy so the
  // bounded exact-callsite budget and its fingerprint cannot drift for an unchanged server.
  const orderedResources = [...input.resources].sort((left, right) => {
    const leftName = normalizeInstallerResourceName(left && left.name) || "";
    const rightName = normalizeInstallerResourceName(right && right.name) || "";
    const leftKey = leftName.toLowerCase();
    const rightKey = rightName.toLowerCase();
    if (leftKey < rightKey) return -1;
    if (leftKey > rightKey) return 1;
    return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
  });
  // A resource whose files are pulled into another resource's context cannot have its own client
  // scripts deferred: the consuming shim runs in that other resource's shared_scripts, which FiveM
  // executes before any client_script of the same manifest - our bootstrap included. Deriving that
  // from the manifests covers es_extended, ox_lib and every future shim without a name list.
  const crossReferencedResources = new Set();
  for (const resource of orderedResources) {
    const name = normalizeInstallerResourceName(resource && resource.name);
    if (!name) continue;
    let manifestSource;
    try {
      manifestSource = nodeFs.readFileSync(
        nodePath.resolve(nodeFs.realpathSync(resource.path), resource.manifest),
        "utf8",
      );
    } catch (_) {
      continue;
    }
    for (const match of manifestSource.matchAll(/['"]@([A-Za-z0-9_.\-]+)\//g)) {
      const referenced = match[1].toLowerCase();
      if (referenced !== name.toLowerCase()) crossReferencedResources.add(referenced);
    }
  }

  for (const resource of orderedResources) {
    try {
      if (!resource || typeof resource !== "object" || Array.isArray(resource)) throw new Error("invalid_resource");
      const name = normalizeInstallerResourceName(resource.name);
      if (!name || name === "Wails" || name === "_cfx_internal") {
        summary.skipped += 1;
        continue;
      }
      if (typeof resource.path !== "string" || resource.path.length < 1 || resource.path.length > 2048) {
        throw new Error("invalid_resource_path");
      }
      if (resource.manifest !== "fxmanifest.lua" && resource.manifest !== "__resource.lua") {
        throw new Error("invalid_manifest_name");
      }
      const resourcePath = nodeFs.realpathSync(resource.path);
      const manifestPath = nodePath.resolve(resourcePath, resource.manifest);
      const relativeManifest = nodePath.relative(resourcePath, manifestPath);
      if (relativeManifest.startsWith("..") || nodePath.isAbsolute(relativeManifest)) throw new Error("manifest_path_escape");
      if (!nodeFs.existsSync(manifestPath)) {
        summary.skipped += 1;
        pushCoverage({
          name, status: "failed", lua: resource.hasLua === true, js: resource.hasJs === true,
          sourceHash: "unavailable", outgoing: [], handlers: [], rpcOutgoing: [], rpcHandlers: [],
          dynamicOutgoing: 0, dynamicHandlers: 0, truncated: true, mysqlProvider: false,
        });
        continue;
      }
      // Escrowed (.fxap) resources are instrumented like any other: their manifest is plain text.
      // Their script files are encrypted, so the scanner cannot read a single callsite. The block
      // carries ESCROW_MARKER_KEY so shared.lua never judges a frame against file contents it
      // cannot read, and the inventory is marked dynamic so no route is treated as exact.
      const escrowed = nodeFs.existsSync(nodePath.join(resourcePath, ".fxap"));
      const original = nodeFs.readFileSync(manifestPath, "utf8");
      const originalHash = sha256Text(nodeCrypto, original);
      const statePath = nodePath.join(resourcePath, CLIENTLOADER_STATE_FILE);
      let clientLoaderState = readClientLoaderState(nodeFs, nodeCrypto, statePath, resource.manifest);
      let staleClientLoaderState = false;
      if (clientLoaderState
          && originalHash !== clientLoaderState.installedSha256
          && originalHash !== clientLoaderState.originalSha256
          && originalHash !== clientLoaderState.previousSha256) {
        // Only a manifest that still carries the loader is ours to protect. Without it the owner
        // replaced the manifest, and restoring the stored original would undo their change.
        if (hasAutoClientLoaderTrace(original)) throw new Error("auto_clientloader_manifest_changed");
        clientLoaderState = null;
        staleClientLoaderState = true;
        if (summary.clientLoader.warnings.length < 64) {
          summary.clientLoader.warnings.push({ resource: name, reason: "stale_clientloader_state" });
        }
      }
      let baseManifest;
      if (clientLoaderState) {
        baseManifest = clientLoaderState.original;
      } else {
        if (hasAutoClientLoaderTrace(original)) throw new Error("auto_clientloader_state_missing");
        const hasSharedManagedEntry = original.includes(MANAGED_BLOCK_START)
          || /wails_shared_integration/i.test(original)
          || /@Wails\/stuff\/(?:shared\/shared\.(?:lua|js)|include\.lua|wails\.(?:lua|js)|client\/include\.lua|server\/include\.lua)/i.test(original);
        baseManifest = hasSharedManagedEntry ? removeManagedManifestEntries(original).content : original;
      }
      const normalizedName = name.toLowerCase();
      const ignoredResource = HARD_IGNORED_RESOURCES.has(normalizedName)
        || resource.ignore === true
        || ignoredResources.has(normalizedName);
      // Runtime metadata is authoritative for ordinary manifests because fxmanifest.lua is Lua and
      // can contain inactive conditional declarations that a static parser cannot evaluate. The
      // one exception is an Auto Clientloader restore: its running metadata describes Wails's
      // transformed manifest while the verified persisted base restores target-owned lanes. Merge
      // that byte-exact base only for this migration so it completes in one full restart.
      const baseResourceResult = clientLoaderState
        ? resourceScriptsFromBaseManifest(resource, baseManifest)
        : { resource, complete: true };
      const effectiveResource = baseResourceResult.resource;
      const scanResult = scanResourceSecurityInventory(
        nodeFs, nodePath, nodeCrypto, effectiveResource, resourcePath, manifestPath, baseManifest,
      );
      const { sourceFiles, customLoader, ...scan } = scanResult;
      const runtimePlanResult = buildManagedRuntimePlan(
        effectiveResource,
        sourceFiles,
        !uninstall && !ignoredResource,
      );
      if (!baseResourceResult.complete) runtimePlanResult.complete = false;
      const desiredRuntimePlan = runtimePlanResult.plan;
      const wantsInstrumentation = managedRuntimePlanHasScripts(desiredRuntimePlan);
      // A known runtime lane can always receive the observation hook. Strict callsite enforcement
      // is decided separately from the completed coverage result: dynamic/truncated inventories
      // stay instrumented but run in bounded compatibility mode, preventing a partially catalogued
      // server handler from deadlocking legitimate cross-resource startup traffic.
      // Lane knowledge and static-callsite completeness are separate properties. An explicit
      // client/server Lua or JS declaration remains safe to instrument even when its body is
      // external, dynamically loaded, or beyond the bounded scanner. Such a resource receives
      // runtime/startup adjudication instead of creating a native-sender/managed-handler split.
      const instrumentable = wantsInstrumentation;
      const runtimePlan = instrumentable ? desiredRuntimePlan : emptyManagedRuntimePlan();
      const status = uninstall
        ? "uninstalled"
        : ignoredResource ? "ignored" : instrumentable ? "instrumented" : "unsupported";
      const opaqueInventory = !runtimePlanResult.complete || escrowed;
      const incompleteOutgoing = opaqueInventory
        && (runtimePlan.clientLua || runtimePlan.clientJs) ? 1 : 0;
      const incompleteHandlers = opaqueInventory
        && (runtimePlan.serverLua || runtimePlan.serverJs) ? 1 : 0;
      const catalogScan = status === "instrumented" ? {
        ...scan,
        dynamicOutgoing: Math.min(4096, scan.dynamicOutgoing + incompleteOutgoing),
        dynamicHandlers: Math.min(4096, scan.dynamicHandlers + incompleteHandlers),
      }
        : { ...scan, outgoing: [], handlers: [], rpcOutgoing: [], rpcHandlers: [] };
      pushCoverage({
        name,
        status,
        lua: resource.hasLua === true || status === "instrumented"
          && (runtimePlan.clientLua || runtimePlan.serverLua),
        js: resource.hasJs === true || status === "instrumented"
          && (runtimePlan.clientJs || runtimePlan.serverJs),
        clientLua: status === "instrumented" && runtimePlan.clientLua,
        clientJs: status === "instrumented" && runtimePlan.clientJs,
        serverLua: status === "instrumented" && runtimePlan.serverLua,
        serverJs: status === "instrumented" && runtimePlan.serverJs,
        trustedBootstrapIgnored: status === "ignored" && HARD_IGNORED_RESOURCES.has(normalizedName),
        ...catalogScan,
      });
      if (customLoader && status === "instrumented" && summary.clientLoader.warnings.length < 64) {
        summary.clientLoader.warnings.push({ resource: name, reason: "custom_loader_detected" });
      }
      // The clientloader ships file bytes to load(); an escrowed file is ciphertext.
      const eligibleForAutoClientLoader = autoClientLoaderEnabled
        && status === "instrumented"
        && !escrowed
        && !ignoredResource
        && !clientLoaderBlacklist.has(normalizedName)
        && !crossReferencedResources.has(normalizedName)
        && !AUTO_CLIENTLOADER_IGNORED_RESOURCES.has(normalizedName);
      const wantsAutoClientLoader = eligibleForAutoClientLoader
        && !startedBeforeWails.has(normalizedName);
      if (eligibleForAutoClientLoader && !wantsAutoClientLoader) {
        summary.clientLoader.skipped += 1;
        if (summary.clientLoader.warnings.length < 64) {
          summary.clientLoader.warnings.push({ resource: name, reason: "started_before_wails" });
        }
      }
      let transformedManifest = baseManifest;
      let autoClientLoaderManaged = false;
      if (wantsAutoClientLoader) {
        const existingClientLoader = scanStaticManifestDeclarations(baseManifest, new Set(["clientloader"]));
        const hasExistingClientLoader = existingClientLoader.dynamic
          || existingClientLoader.declarations.length > 0;
        let transformation;
        if (hasExistingClientLoader) {
          // A loader is part of the target resource's own bootstrap and trust model. Replacing even
          // a recognized loader can reorder its security hello, event signing, NUI and framework
          // initialization. Auto Clientloader therefore never takes ownership of a resource that
          // already declares clientloader metadata; only Wails shared instrumentation is added.
          summary.clientLoader.skipped += 1;
          if (summary.clientLoader.warnings.length < 64) {
            summary.clientLoader.warnings.push({
              resource: name,
              reason: "existing_clientloader_detected",
            });
          }
        } else {
          transformation = buildGenericAutoClientLoader(nodeFs, nodePath, baseManifest, resourcePath);
        }
        if (transformation && transformation.changed) {
          transformedManifest = transformation.content;
          autoClientLoaderManaged = true;
        } else if (!hasExistingClientLoader) {
          summary.clientLoader.skipped += 1;
        }
      }
      // monitor keeps its ignored/trusted-bootstrap coverage entry (no event catalog, no strict
      // intents) and only receives shared.lua as a client script, under the guard marker.
      const guardPlan = normalizedName === GUARD_ONLY_RESOURCE && !uninstall
        && resource.ignore !== true && !ignoredResources.has(normalizedName)
        && buildManagedRuntimePlan(effectiveResource, sourceFiles, true).plan.clientLua === true
        ? { ...emptyManagedRuntimePlan(), clientLua: true }
        : null;
      const next = guardPlan
        ? buildManagedManifest(baseManifest, guardPlan, GUARD_MARKER)
        : buildManagedManifest(transformedManifest, runtimePlan, INSTALL_MARKER, escrowed);
      const nextHash = sha256Text(nodeCrypto, next);
      if (autoClientLoaderManaged) {
        const nextState = {
          version: CLIENTLOADER_STATE_VERSION,
          manifest: resource.manifest,
          originalBase64: Buffer.from(baseManifest, "utf8").toString("base64"),
          originalSha256: sha256Text(nodeCrypto, baseManifest),
          installedSha256: nextHash,
          previousSha256: originalHash,
        };
        if (!clientLoaderState || clientLoaderState.installedSha256 !== nextHash
            || clientLoaderState.originalSha256 !== nextState.originalSha256) {
          writeClientLoaderState(nodeFs, statePath, nextState);
        }
        if (next === original) summary.clientLoader.unchanged += 1;
        else summary.clientLoader.installed += 1;
      } else if (clientLoaderState) {
        summary.clientLoader.restored += 1;
      }
      const dropClientLoaderState = !autoClientLoaderManaged && (clientLoaderState || staleClientLoaderState);
      if (next === original) {
        if (dropClientLoaderState) nodeFs.rmSync(statePath, { force: true });
        summary.unchanged += 1;
        continue;
      }
      const hadManagedEntry = /@Wails\/stuff\//i.test(original) || /wails_shared_integration/i.test(original);
      // Last line of defence, independent of every decision above: a hard-ignored resource
      // (txAdmin's monitor) may only ever be written back to its verified original manifest or to
      // exactly that original plus the client-only guard block. Never a loader, never a dependency.
      if (HARD_IGNORED_RESOURCES.has(normalizedName)) {
        const guardManifest = guardPlan ? buildManagedManifest(baseManifest, guardPlan, GUARD_MARKER) : null;
        if (/wails_auto_clientloader|@Wails\/stuff\/clientloader\/|dependency\s*\(?\s*['"]Wails['"]/i.test(next)
            || (next !== baseManifest && next !== guardManifest)) {
          throw new Error("hard_ignored_resource_write_refused");
        }
      }
      if (normalizedName === GUARD_ONLY_RESOURCE) {
        // Some hosts ship FXServer artifacts read-only. The guard is extra coverage, not a trust
        // boundary: a refused write is reported, never an installer error that holds the restart.
        try {
          replaceFileWithRollback(nodeFs, nodePath, manifestPath, next);
        } catch (_) {
          if (summary.clientLoader.warnings.length < 64) {
            summary.clientLoader.warnings.push({ resource: name, reason: "monitor_guard_unwritable" });
          }
          summary.unchanged += 1;
          continue;
        }
      } else {
        replaceFileWithRollback(nodeFs, nodePath, manifestPath, next);
      }
      if (dropClientLoaderState) nodeFs.rmSync(statePath, { force: true });
      if (guardPlan) {
        if (hadManagedEntry) summary.updated += 1;
        else summary.installed += 1;
      } else if (ignoredResource || !managedRuntimePlanHasScripts(runtimePlan)) summary.removed += 1;
      else if (hadManagedEntry) summary.updated += 1;
      else summary.installed += 1;
    } catch (error) {
      const coverageName = normalizeInstallerResourceName(resource && resource.name);
      if (coverageName && coverageName !== "Wails" && coverageName !== "_cfx_internal"
          && !summary.coverage.resources.some((entry) => entry.name === coverageName)) {
        pushCoverage({
          name: coverageName,
          status: "failed",
          lua: resource && resource.hasLua === true,
          js: resource && resource.hasJs === true,
          sourceHash: "unavailable",
          outgoing: [], handlers: [], rpcOutgoing: [], rpcHandlers: [],
          dynamicOutgoing: 0, dynamicHandlers: 0, truncated: true, mysqlProvider: false,
        });
      }
      if (summary.errors.length < 64) {
        summary.errors.push({
          resource: normalizeInstallerResourceName(resource && resource.name) || "unknown",
          error: error && typeof error.message === "string" ? error.message.slice(0, 160) : "installer_error",
        });
      }
    }
  }
  const fingerprintResources = summary.coverage.resources
    .map((entry) => ({
      name: entry.name,
      status: entry.status,
      lua: entry.lua,
      js: entry.js,
      clientLua: entry.clientLua,
      clientJs: entry.clientJs,
      serverLua: entry.serverLua,
      serverJs: entry.serverJs,
      trustedBootstrapIgnored: entry.trustedBootstrapIgnored,
      sourceHash: entry.sourceHash,
      outgoing: [...entry.outgoing].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      handlers: [...entry.handlers].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      rpcOutgoing: [...entry.rpcOutgoing].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      rpcHandlers: [...entry.rpcHandlers].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      dynamicOutgoing: entry.dynamicOutgoing,
      dynamicHandlers: entry.dynamicHandlers,
      truncated: entry.truncated,
      mysqlProvider: entry.mysqlProvider === true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  summary.coverage.fingerprint = nodeCrypto.createHash("sha256").update(JSON.stringify({
    version: summary.coverage.version,
    totals: summary.coverage.totals,
    resources: fingerprintResources,
    truncated: summary.coverage.truncated,
  })).digest("hex");
  return summary;
}

function runInstallerChild() {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (Buffer.byteLength(input, "utf8") > MAX_INSTALLER_INPUT_BYTES) {
      process.stderr.write("installer_input_too_large");
      process.exit(2);
    }
  });
  process.stdin.on("end", async () => {
    try {
      const result = await runInstaller(JSON.parse(input));
      process.stdout.write(JSON.stringify(result));
    } catch (error) {
      process.stderr.write(error && typeof error.message === "string" ? error.message : "installer_failed");
      process.exitCode = 1;
    }
  });
  process.stdin.resume();
}

function installRuntimeHooks() {
  if (typeof IsDuplicityVersion !== "function") return;
  const isServer = IsDuplicityVersion();
  // Capture the constructor before any later resource code can replace global Error with a
  // forged stack producer. The stack is still only corroborating metadata: the opaque Wails
  // bridge capability, installer inventory and server policy remain independent requirements.
  const trustedError = Error;
  const trustedDateNow = Date.now.bind(Date);
  const originalGetGameTimer = globalThis.GetGameTimer;
  const originalGetNumResourceMetadata = globalThis.GetNumResourceMetadata;
  const originalGetResourceMetadata = globalThis.GetResourceMetadata;
  const originalLoadResourceFile = globalThis.LoadResourceFile;
  const originalGetResourceState = globalThis.GetResourceState;
  const originalGetInvokingResource = globalThis.GetInvokingResource;
  const originalLifecycleAddEventHandler = globalThis.AddEventHandler;
  const originalLifecycleOn = globalThis.on;
  const originalLifecycleEmit = typeof globalThis.emit === "function"
    ? globalThis.emit
    : globalThis.TriggerEvent;
  const originalSetTimeout = globalThis.setTimeout;
  const lastObservation = new Map();
  const currentResourceName = typeof GetCurrentResourceName === "function" ? GetCurrentResourceName() : "";

  // `started` describes the Cfx resource state, not whether every queued client chunk has reached
  // its export declarations. Use the same explicit post-export handshake as the Lua runtime so no
  // injected manifest resolves Wails's event-backed exports during the global initialization batch.
  const installedRuntimeProbeEvent = "__cfx_internal:wails:installed-runtime-probe";
  const installedRuntimeReadyEvent = "__cfx_internal:wails:installed-runtime-ready";
  let wailsProviderExportsReady = false;
  let targetRuntimeBootstrapComplete = isServer;
  let wailsRuntimeExportsReady = false;
  if (isServer) {
    wailsRuntimeExportsReady = typeof originalGetResourceState !== "function";
    if (!wailsRuntimeExportsReady) {
      try { wailsRuntimeExportsReady = originalGetResourceState("Wails") === "started"; }
      catch (_) { wailsRuntimeExportsReady = false; }
    }
  }
  let wailsRuntimeStartedOnce = wailsRuntimeExportsReady;
  // Wails' answer to IsInstalledEventIgnored, per event name (see isIgnoredEvent).
  const ignoredEventCache = { entries: new Map(), resetAt: null };
  function refreshInstalledRuntimeReadiness() {
    if (isServer || (wailsProviderExportsReady && targetRuntimeBootstrapComplete)) {
      wailsRuntimeExportsReady = true;
      wailsRuntimeStartedOnce = true;
    }
  }
  const lifecycleRegistrar = typeof originalLifecycleAddEventHandler === "function"
    ? originalLifecycleAddEventHandler
    : originalLifecycleOn;
  if (typeof lifecycleRegistrar === "function") {
    const startEventName = isServer ? "onServerResourceStart" : "onClientResourceStart";
    const stopEventName = isServer ? "onServerResourceStop" : "onClientResourceStop";
    if (!isServer) {
      lifecycleRegistrar(installedRuntimeReadyEvent, () => {
        let invokingResource = null;
        try { invokingResource = originalGetInvokingResource(); } catch (_) {}
        if (invokingResource !== "Wails") return;
        wailsProviderExportsReady = true;
        refreshInstalledRuntimeReadiness();
      });
    }
    lifecycleRegistrar(startEventName, (startedResource) => {
      if (isServer && startedResource === "Wails") {
        wailsRuntimeExportsReady = true;
        wailsRuntimeStartedOnce = true;
        return;
      }
      if (startedResource === currentResourceName) {
        if (isServer && typeof originalGetResourceState === "function") {
          try {
            if (originalGetResourceState("Wails") === "started") {
              wailsRuntimeExportsReady = true;
              wailsRuntimeStartedOnce = true;
            }
          } catch (_) {}
        } else if (!isServer && typeof originalSetTimeout === "function") {
          originalSetTimeout(() => {
            targetRuntimeBootstrapComplete = true;
            refreshInstalledRuntimeReadiness();
          }, 0);
        } else if (!isServer) {
          targetRuntimeBootstrapComplete = true;
          refreshInstalledRuntimeReadiness();
        }
      }
    });
    lifecycleRegistrar(stopEventName, (stoppedResource) => {
      if (stoppedResource === "Wails") {
        wailsProviderExportsReady = false;
        wailsRuntimeExportsReady = false;
        ignoredEventCache.entries = new Map();
        ignoredEventCache.resetAt = null;
      }
    });
  } else if (!isServer) {
    // Deterministic unit runtimes without Cfx lifecycle APIs retain the historical strict mode.
    wailsProviderExportsReady = true;
    targetRuntimeBootstrapComplete = true;
    refreshInstalledRuntimeReadiness();
  }
  if (!isServer && typeof originalLifecycleEmit === "function") {
    try { originalLifecycleEmit(installedRuntimeProbeEvent, currentResourceName); } catch (_) {}
  }

  function wailsRuntimeBootstrapPending() {
    return !wailsRuntimeExportsReady && !wailsRuntimeStartedOnce;
  }

function validEventName(eventName) {
  return typeof eventName === "string" && eventName.length >= 1 && eventName.length <= 160
    && !/[\0\r\n]/.test(eventName);
}

// Match WaveShield's native-route exclusions for FiveM bootstrap and control-plane events. These
// events must be able to initialize map/session/spawn state before protected business traffic.
const ignoredEventExact = new Set([
  "onResourceStarting",
  "mumbleDisconnected",
  "entityDamaged",
  "onClientResourceStart",
  "onResourceStop",
  "gameEventTriggered",
  "onClientResourceStop",
  "populationPedCreating",
  "mumbleConnected",
  "onServerResourceStart",
  "onServerResourceStop",
  "onResourceListRefresh",
  "playerConnecting",
  "playerDropped",
  "playerJoining",
  "rconCommand",
  "weaponDamageEvent",
  "vehicleComponentControlEvent",
  "ptFxEvent",
  "removeAllWeaponsEvent",
  "removeWeaponEvent",
  "startProjectileEvent",
  "giveWeaponEvent",
  "clearPedTasksEvent",
  "fireEvent",
  "respawnPlayerPedEvent",
  "explosionEvent",
  "entityCreated",
  "entityCreating",
  "entityRemoved",
  "playerEnteredScope",
  "playerLeftScope",
  "hostingSession",
  "hostedSession",
  "sessionHostResult",
  "getMapDirectives",
  "playerSpawned",
  "onClientMapStart",
  "onClientMapStop",
  "onClientGameTypeStart",
  "onClientGameTypeStop",
  "onMapStart",
  "onMapStop",
  "onGameTypeStart",
  "onGameTypeStop",
  "CEvent",
]);
const ignoredEventPrefixes = [
  "__wails_clientloader:",
  "__cfx_internal:",
  "__cfx_nui:",
  "txaLogger:",
  "txsv:",
  "baseevents:",
  "mapmanager:",
  "pmc__callback_retval:",
  "_WS:webrtc:",
];

// ox_lib/esx_lib callbacks are Lua-only. A .lua manifest reference must never grant their native
// __ox_cb_/__xLib_cb_ protocol to a JavaScript VM in a mixed-runtime resource; JS calls using the
// same event names continue through normal Wails network authorization.
const trustedOxCallbackProtocol = false;
const trustedXlibCallbackProtocol = false;

function isTrustedFrameworkCallbackEvent(eventName) {
  if (!validEventName(eventName)) return false;
  const normalized = eventName.toLowerCase();
  return trustedOxCallbackProtocol
      && (normalized === "ox_lib:validatecallback" || normalized.startsWith("__ox_cb_"))
    || trustedXlibCallbackProtocol
      && (normalized === "xlib:validatecallback" || normalized.startsWith("__xlib_cb_"));
}

// Cfx exports are resolved over the local event bus. Do not add this prefix to
// ignoredEventPrefixes: that list is also used by emitNet/TriggerServerEvent, whereas export
// lookup needs an exception only from the client-local emit/TriggerEvent callsite guard.
function isCfxLocalExportEvent(eventName) {
  return validEventName(eventName) && eventName.startsWith("__cfx_export_");
}

function isIgnoredEvent(eventName) {
  if (!validEventName(eventName)) return false;
  if (ignoredEventExact.has(eventName) || isTrustedFrameworkCallbackEvent(eventName)
      || ignoredEventPrefixes.some((prefix) => eventName.startsWith(prefix))) return true;
  if (!wailsRuntimeExportsReady) return false;
  // Same cache as shared.lua's isIgnoredEvent: the answer depends only on this resource and the
  // policy's IgnoredEvents. Dropped every 5s, on Wails stop and past 1024 names; a failed call is
  // not cached.
  const now = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
  const cache = ignoredEventCache;
  if (typeof now !== "number" || cache.resetAt === null || now < cache.resetAt
      || now - cache.resetAt >= 5000 || cache.entries.size >= 1024) {
    cache.entries = new Map();
    cache.resetAt = typeof now === "number" ? now : null;
  }
  const cached = cache.entries.get(eventName);
  if (cached !== undefined) return cached;
  try {
    const wailsExports = globalThis.exports && globalThis.exports.Wails;
    const ignored = Boolean(wailsExports && typeof wailsExports.IsInstalledEventIgnored === "function"
      && wailsExports.IsInstalledEventIgnored(eventName) === true);
    if (typeof now === "number") cache.entries.set(eventName, ignored);
    return ignored;
  } catch (_) {
    return false;
  }
}

  function installedRpcName(eventName, args) {
    if (!validEventName(eventName) || !Array.isArray(args)) return null;
    const normalized = eventName.toLowerCase();
    const isRpcTransport = normalized === "esx:triggerservercallback"
      || normalized === "qbcore:server:triggercallback"
      || normalized === "ox_lib:validatecallback";
    if (!isRpcTransport) return null;
    const name = args[0];
    if (typeof name !== "string" || name.length < 1 || name.length > 160 || /[\0\r\n]/.test(name)) {
      return false;
    }
    return name;
  }

  // Lua resources use RegisterNetEvent/AddEventHandler; JavaScript resources normally use onNet.
  // Both paths validate the authenticated intent before the resource callback runs. Local server
  // events have source=0 and retain their original behavior.
  if (isServer) {
    const originalGetConvar = globalThis.GetConvar;
    if (typeof originalGetConvar === "function") {
      globalThis.GetConvar = function (varName, ...args) {
        if (wailsRuntimeBootstrapPending()) return originalGetConvar(varName, ...args);
        if (!wailsRuntimeExportsReady) return "";
        let blocked = false;
        try {
          const wailsExports = globalThis.exports && globalThis.exports.Wails;
          blocked = Boolean(wailsExports
            && typeof wailsExports.CheckInstalledConvarAccess === "function"
            && wailsExports.CheckInstalledConvarAccess(varName, "js") === true);
        } catch (_) {}
        return blocked ? "" : originalGetConvar(varName, ...args);
      };
    }
    const originalPerformHttpRequest = globalThis.PerformHttpRequest;
    if (typeof originalPerformHttpRequest === "function") {
      globalThis.PerformHttpRequest = function (url, callback, method, data, headers, ...args) {
        if (wailsRuntimeBootstrapPending()) {
          return originalPerformHttpRequest(url, callback, method, data, headers, ...args);
        }
        if (!wailsRuntimeExportsReady) return undefined;
        let blocked = false;
        try {
          const wailsExports = globalThis.exports && globalThis.exports.Wails;
          blocked = Boolean(wailsExports
            && typeof wailsExports.CheckInstalledHttpRequest === "function"
            && wailsExports.CheckInstalledHttpRequest(url) === true);
        } catch (_) {}
        if (blocked) return undefined;
        return originalPerformHttpRequest(url, callback, method, data, headers, ...args);
      };
    }

    const networkEvents = new Set();
    const protectedNetworkRegistrations = new Set();
    const protectedEventCallbacks = new Map();
    const protectedEventCallbacksDirty = new Set();
    const protectedEventDispatchers = new Map();

    function describePayload(args) {
      const seen = new Set();
      let bytes = 0;
      let depth = 0;
      let valid = Array.isArray(args) && args.length <= 32;
      function visit(value, level) {
        if (!valid) return;
        if (level > 6) { valid = false; return; }
        depth = Math.max(depth, level);
        if (value === null || value === undefined || typeof value === "boolean") bytes += 1;
        else if (typeof value === "number") {
          if (!Number.isFinite(value)) { valid = false; return; }
          bytes += 8;
        } else if (typeof value === "bigint") bytes += 8;
        else if (typeof value === "string") bytes += Buffer.byteLength(value, "utf8");
        else if (Array.isArray(value) || (value && typeof value === "object")) {
          if (seen.has(value)) { valid = false; return; }
          seen.add(value);
          if (Array.isArray(value)) {
            const entryCount = value.length;
            if (entryCount > 256) { valid = false; seen.delete(value); return; }
            for (let index = 0; index < entryCount; index += 1) {
              if (!(index in value)) throw new TypeError("sparse array payload");
              visit(index, level + 1);
              visit(value[index], level + 1);
              if (bytes > 65536) { valid = false; break; }
            }
          } else {
            const entries = Object.entries(value);
            if (entries.length > 256) { valid = false; seen.delete(value); return; }
            for (const [key, child] of entries) {
              visit(key, level + 1);
              visit(child, level + 1);
              if (bytes > 65536) { valid = false; break; }
            }
          }
          seen.delete(value);
        } else valid = false;
        if (bytes > 65536) valid = false;
      }
      for (const value of args) visit(value, 1);
      return { count: args.length, bytes, depth, valid };
    }

    function dispatchProtectedEvent(eventName, args) {
      const sender = Number(globalThis.source);
      if (Number.isSafeInteger(sender) && sender > 0 && networkEvents.has(eventName)
          && !isIgnoredEvent(eventName)) {
        let allowed = false;
        try {
          const wailsExports = globalThis.exports && globalThis.exports.Wails;
          const payload = describePayload(args);
          payload.rpcName = installedRpcName(eventName, args);
          allowed = Boolean(wailsExports
            && typeof wailsExports.ConsumeInstalledServerEvent === "function"
            && wailsExports.ConsumeInstalledServerEvent(eventName, sender, "js", payload) === true);
        } catch (_) {}
        // One protected dispatcher represents exactly one real Cfx delivery. Every replay,
        // including a second delivery in the same scheduler tick, therefore consumes a fresh
        // intent before any sibling resource handler can run.
        if (!allowed) return undefined;
      }

      let callbacks = protectedEventCallbacks.get(eventName) || [];
      if (protectedEventCallbacksDirty.has(eventName)) {
        callbacks = callbacks.filter((entry) => entry.active);
        protectedEventCallbacks.set(eventName, callbacks);
        protectedEventCallbacksDirty.delete(eventName);
      }
      const callbackCount = callbacks.length;
      for (let index = 0; index < callbackCount; index += 1) {
        const entry = callbacks[index];
        if (!entry.active) continue;
        const callback = entry.callback;
        callback(...args);
      }
      return undefined;
    }

    const originalAddEventHandler = globalThis.AddEventHandler;
    const originalRemoveEventHandler = globalThis.RemoveEventHandler;
    function ensureProtectedDispatcher(eventName, registrar) {
      if (protectedEventDispatchers.has(eventName)) return true;
      if (typeof registrar !== "function") return false;
      const dispatcher = (...args) => dispatchProtectedEvent(eventName, args);
      protectedEventDispatchers.set(eventName, { callback: dispatcher, registrar });
      try {
        registrar(eventName, dispatcher);
      } catch (error) {
        protectedEventDispatchers.delete(eventName);
        throw error;
      }
      return true;
    }

    function addProtectedEventHandler(eventName, callback, registrar) {
      if (typeof callback !== "function") return registrar(eventName, callback);
      if (!ensureProtectedDispatcher(eventName, registrar)) return undefined;
      const entry = { active: true, callback, eventName };
      const callbacks = protectedEventCallbacks.get(eventName) || [];
      callbacks.push(entry);
      protectedEventCallbacks.set(eventName, callbacks);
      // FiveM's JS addEventListener/onNet API returns undefined; removal uses the original
      // (eventName, callback) pair rather than Lua's opaque registration handle.
      return undefined;
    }

    function removeProtectedEventHandler(eventName, callback) {
      const callbacks = protectedEventCallbacks.get(eventName);
      if (!Array.isArray(callbacks)) return false;
      let removed = false;
      for (let index = callbacks.length - 1; index >= 0; index -= 1) {
        const entry = callbacks[index];
        if (entry.active && entry.callback === callback) {
          entry.active = false;
          removed = true;
          break;
        }
      }
      if (!removed) return false;
      const hasActiveCallbacks = callbacks.some((entry) => entry.active);
      if (hasActiveCallbacks) {
        protectedEventCallbacksDirty.add(eventName);
      } else {
        protectedEventCallbacks.delete(eventName);
        protectedEventCallbacksDirty.delete(eventName);
        const dispatcher = protectedEventDispatchers.get(eventName);
        if (dispatcher && typeof originalRemoveEventHandler === "function") {
          originalRemoveEventHandler(eventName, dispatcher.callback);
          protectedEventDispatchers.delete(eventName);
        }
      }
      return true;
    }

    if (typeof originalAddEventHandler === "function") {
      globalThis.AddEventHandler = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) {
          return originalAddEventHandler(eventName, callback);
        }
        return addProtectedEventHandler(eventName, callback, originalAddEventHandler);
      };
    }

    if (typeof originalRemoveEventHandler === "function") {
      globalThis.RemoveEventHandler = function (eventName, callback, ...args) {
        if (validEventName(eventName) && typeof callback === "function"
            && removeProtectedEventHandler(eventName, callback)) {
          return undefined;
        }
        return originalRemoveEventHandler(eventName, callback, ...args);
      };
    }

    const originalRegisterNetEvent = globalThis.RegisterNetEvent;
    for (const registerName of ["RegisterNetEvent", "RegisterServerEvent"]) {
      const originalRegister = globalThis[registerName];
      if (typeof originalRegister !== "function") continue;
      globalThis[registerName] = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) return originalRegister(eventName, callback);
        networkEvents.add(eventName);
        if (typeof callback === "function") {
          if (typeof originalAddEventHandler === "function") {
            originalRegister(eventName);
            protectedNetworkRegistrations.add(eventName);
            return addProtectedEventHandler(eventName, callback, originalAddEventHandler);
          }
          const handle = addProtectedEventHandler(eventName, callback, originalRegister);
          protectedNetworkRegistrations.add(eventName);
          return handle;
        }
        protectedNetworkRegistrations.add(eventName);
        return originalRegister(eventName);
      };
    }

    const originalOnNet = globalThis.onNet;
    if (typeof originalOnNet === "function") {
      globalThis.onNet = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) return originalOnNet(eventName, callback);
        networkEvents.add(eventName);
        if (typeof callback !== "function") return originalOnNet(eventName, callback);
        if (!protectedEventDispatchers.has(eventName)) {
          const handle = addProtectedEventHandler(eventName, callback, originalOnNet);
          protectedNetworkRegistrations.add(eventName);
          return handle;
        }
        if (!protectedNetworkRegistrations.has(eventName)) {
          // An AddEventHandler dispatcher may predate onNet. Prefer FiveM's explicit net-safe
          // marker so no permanent no-op listener is needed alongside the central dispatcher.
          if (typeof originalRegisterNetEvent === "function") originalRegisterNetEvent(eventName);
          else originalOnNet(eventName, () => undefined);
          protectedNetworkRegistrations.add(eventName);
        }
        return addProtectedEventHandler(eventName, callback, originalOnNet);
      };
    }
  } else {
    const clientNetworkEvents = new Set();
    const localEventDispatchActive = new Set();
    const declaredExternalClientSources = new Set();
    const declaredExternalClientPrefixes = [];
    const declaredExternalResourceNames = new Set();
    if (typeof originalGetNumResourceMetadata === "function"
        && typeof originalGetResourceMetadata === "function") {
      for (const metadataKey of ["client_script", "shared_script"]) {
        let count = 0;
        try { count = Number(originalGetNumResourceMetadata(currentResourceName, metadataKey)); } catch (_) {}
        if (!Number.isSafeInteger(count) || count < 0 || count > 1024) continue;
        for (let index = 0; index < count; index += 1) {
          let sourcePath;
          try { sourcePath = originalGetResourceMetadata(currentResourceName, metadataKey, index); }
          catch (_) { continue; }
          if (typeof sourcePath !== "string") continue;
          sourcePath = sourcePath.replaceAll("\\", "/");
          const lower = sourcePath.toLowerCase();
          if (sourcePath.startsWith("@") && !lower.startsWith("@wails/stuff/shared/")
              && /\.(?:js|mjs|cjs)$/.test(lower) && sourcePath.length <= 512
              && !/[\0\r\n]/.test(sourcePath) && !sourcePath.includes("../")) {
            const wildcardAt = sourcePath.indexOf("*");
            if (wildcardAt >= 0) {
              const prefix = sourcePath.slice(0, wildcardAt);
              if (prefix.length >= 3 && prefix.indexOf("/", 1) >= 0) {
                declaredExternalClientPrefixes.push(prefix);
              }
            } else declaredExternalClientSources.add(sourcePath);
          }
        }
      }
      // Every declared external resource, whatever its file type, is a library the Lua provenance
      // attributes too (see declaredLibraryCallsite). Wails and this resource are never external.
      for (const metadataKey of ["client_script", "shared_script", "file"]) {
        let count = 0;
        try { count = Number(originalGetNumResourceMetadata(currentResourceName, metadataKey)); } catch (_) {}
        if (!Number.isSafeInteger(count) || count < 0 || count > 1024) continue;
        for (let index = 0; index < count; index += 1) {
          let sourcePath;
          try { sourcePath = originalGetResourceMetadata(currentResourceName, metadataKey, index); }
          catch (_) { continue; }
          if (typeof sourcePath !== "string" || !sourcePath.startsWith("@")) continue;
          const slash = sourcePath.indexOf("/", 1);
          if (slash <= 1) continue;
          const resourceName = sourcePath.slice(1, slash).toLowerCase();
          if (resourceName === "wails" || resourceName === currentResourceName.toLowerCase()) continue;
          if (/^[a-z0-9_.-]{1,64}$/.test(resourceName)) declaredExternalResourceNames.add(resourceName);
        }
      }
    }
    // The declared sources are final once the manifest is read above; their search strings are
    // built once here instead of on every stack line of every caller check.
    const externalSourceMarkers = Array.from(declaredExternalClientSources, (sourcePath) => ({
      file: sourcePath, at: `@${sourcePath.slice(1)}`, slash: `/${sourcePath.slice(1)}`,
    }));
    const externalPrefixMarkers = declaredExternalClientPrefixes.map((prefix) => ({
      at: `@${prefix.slice(1)}`, slash: `/${prefix.slice(1)}`,
    }));
    // Sender names of the network bridges and of the local dispatch, and the bounded text of each declared
    // library file (null when it is unreadable or too large). Bounded because injected code can name
    // arbitrary paths.
    const externalSenderPattern = /\b(?:emitNet|TriggerServerEvent|TriggerLatentServerEvent)\b/;
    const externalLocalSenderPattern = /\b(?:emit|TriggerEvent)\b/;
    const declaredLibrarySourceCache = new Map();
    function declaredLibrarySourceLines(resourceName, path) {
      const key = `${resourceName}\0${path}`;
      if (declaredLibrarySourceCache.has(key)) return declaredLibrarySourceCache.get(key);
      let lines = null;
      try {
        const text = typeof originalLoadResourceFile === "function"
          ? originalLoadResourceFile(resourceName, path) : null;
        if (typeof text === "string" && text.length > 0 && text.length <= 512 * 1024) {
          lines = text.split("\n");
        }
      } catch (_) { lines = null; }
      if (declaredLibrarySourceCache.size >= 64) declaredLibrarySourceCache.clear();
      declaredLibrarySourceCache.set(key, lines);
      return lines;
    }
    // A stack line in a file of a declared external resource is a bridge caller when that file is
    // readable and its cited line names the sender. JS frames carry no header to compare the file with
    // (Lua does), so this is a line check; the server still decides whether that callsite may send.
    function declaredLibraryCallsite(line, senderPattern) {
      if (declaredExternalResourceNames.size === 0) return null;
      const lowerLine = line.toLowerCase();
      for (const resourceName of declaredExternalResourceNames) {
        const marker = `@${resourceName}/`;
        const markerIndex = lowerLine.indexOf(marker);
        if (markerIndex === -1) continue;
        const location = line.match(/:(\d+):(\d+)\)?\s*$/);
        const sourceLine = location && Number(location[1]);
        if (!location || !Number.isSafeInteger(sourceLine) || sourceLine < 1 || sourceLine > 10_000_000) return null;
        const locationStart = line.lastIndexOf(`:${location[1]}:${location[2]}`);
        if (locationStart <= markerIndex) return null;
        const file = line.slice(markerIndex, locationStart);
        if (file.slice(0, marker.length).toLowerCase() !== marker) return null;
        const path = file.slice(marker.length);
        if (!path || path.length > 512 || path.includes("..") || path.includes("\0")) return null;
        const lines = declaredLibrarySourceLines(file.slice(1, marker.length - 1), path);
        const sourceText = lines && lines[sourceLine - 1];
        if (typeof sourceText !== "string" || !senderPattern.test(sourceText)) return null;
        return { file, line: sourceLine };
      }
      return null;
    }
    const ownResourceMarkers = [`@${currentResourceName}/`, `/${currentResourceName}/`];
    function managedCallerInfo(senderPattern = externalSenderPattern) {
      if (!currentResourceName) return null;
      let stack = "";
      try { stack = String(new trustedError().stack || ""); } catch (_) { return null; }
      const normalized = stack.replaceAll("\\", "/");
      for (const line of normalized.split("\n")) {
        for (const marker of externalSourceMarkers) {
          if (!line.includes(marker.at) && !line.includes(marker.slash)) continue;
          const location = line.match(/:(\d+):(\d+)\)?\s*$/);
          const sourceLine = location && Number(location[1]);
          if (Number.isSafeInteger(sourceLine) && sourceLine >= 1 && sourceLine <= 10_000_000) {
            return { file: marker.file, line: sourceLine };
          }
        }
        for (const marker of externalPrefixMarkers) {
          if (!line.includes(marker.at) && !line.includes(marker.slash)) continue;
          const location = line.match(/:(\d+):(\d+)\)?\s*$/);
          const sourceLine = location && Number(location[1]);
          if (Number.isSafeInteger(sourceLine) && sourceLine >= 1 && sourceLine <= 10_000_000) {
            const markerIndex = Math.max(line.indexOf(marker.at), line.indexOf(marker.slash));
            const locationStart = line.lastIndexOf(`:${location[1]}:${location[2]}`);
            const externalFile = line.slice(markerIndex, locationStart).replace(/^\//, "@");
            if (/\.(?:js|mjs|cjs)$/i.test(externalFile)) {
              return { file: externalFile, line: sourceLine };
            }
          }
        }
        const libraryCallsite = declaredLibraryCallsite(line, senderPattern);
        if (libraryCallsite) return libraryCallsite;
        for (const marker of ownResourceMarkers) {
          const markerIndex = line.indexOf(marker);
          if (markerIndex === -1) continue;
          const location = line.match(/:(\d+):(\d+)\)?\s*$/);
          if (!location) continue;
          const fileStart = markerIndex + marker.length;
          const locationStart = line.lastIndexOf(`:${location[1]}:${location[2]}`);
          const file = line.slice(fileStart, locationStart).replace(/^\/+/, "");
          const sourceLine = Number(location[1]);
          if (file.length >= 1 && file.length <= 512 && !file.includes("..")
              && Number.isSafeInteger(sourceLine) && sourceLine >= 1 && sourceLine <= 10_000_000) {
            return { file, line: sourceLine };
          }
        }
      }
      return null;
    }

    function authoritativeServerCallback() {
      if (Number(globalThis.source) !== 65535 || typeof GetInvokingResource !== "function") return false;
      try {
        const invokingResource = GetInvokingResource();
        return invokingResource === null || invokingResource === undefined || invokingResource === false;
      } catch (_) {
        return false;
      }
    }

    // Local Cfx events legitimately cross resource/VM boundaries. The sender-side dispatch Set
    // cannot cross that VM boundary, so authorize the receiver only when Cfx identifies a
    // different, currently running resource carrying this exact live integration marker.
    // Server-originated events, same-VM raw calls and uninstrumented callers remain on their
    // existing independent checks.
    function installedResourceCrossResourceLocalCallback(eventName) {
      if (!validEventName(eventName)) return false;
      if (typeof originalGetInvokingResource !== "function"
          || typeof originalGetResourceMetadata !== "function"
          || typeof originalGetResourceState !== "function") return false;
      try {
        const invokingResource = originalGetInvokingResource();
        if (typeof invokingResource !== "string" || invokingResource.length < 1
            || invokingResource.length > 128
            || invokingResource.toLowerCase() === String(currentResourceName || "").toLowerCase()
            || originalGetResourceMetadata(invokingResource, "wails_shared_integration", 0) !== "6") {
          return false;
        }
        const resourceState = originalGetResourceState(invokingResource);
        return resourceState === "started" || resourceState === "starting";
      } catch (_) {
        return false;
      }
    }

    function guardedClientHandler(eventName, callback) {
      if (typeof callback !== "function") return callback;
      return function (...args) {
        // A target resource can initialize before Wails in the client resource order. Until the
        // provider's own start event completes, keep this wrapper transparent so no bootstrap
        // event waits on an authorization bridge that cannot exist yet.
        if (wailsRuntimeBootstrapPending()) return callback(...args);
        if (!wailsRuntimeExportsReady) return undefined;
        if (clientNetworkEvents.has(eventName)
            && !isIgnoredEvent(eventName)
            && !authoritativeServerCallback()
            && !installedResourceCrossResourceLocalCallback(eventName)
            && !localEventDispatchActive.has(eventName)) return undefined;
        return callback(...args);
      };
    }

    const originalClientAddEventHandler = globalThis.AddEventHandler;
    if (typeof originalClientAddEventHandler === "function") {
      globalThis.AddEventHandler = function (eventName, callback) {
        return originalClientAddEventHandler(eventName, validEventName(eventName) && !isIgnoredEvent(eventName)
          ? guardedClientHandler(eventName, callback)
          : callback);
      };
    }

    const originalClientRegisterNetEvent = globalThis.RegisterNetEvent;
    if (typeof originalClientRegisterNetEvent === "function") {
      globalThis.RegisterNetEvent = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) {
          return originalClientRegisterNetEvent(eventName, callback);
        }
        clientNetworkEvents.add(eventName);
        const registration = originalClientRegisterNetEvent(eventName);
        if (typeof callback === "function" && typeof originalClientAddEventHandler === "function") {
          return originalClientAddEventHandler(eventName, guardedClientHandler(eventName, callback));
        }
        return registration;
      };
    }

    const originalClientOnNet = globalThis.onNet;
    if (typeof originalClientOnNet === "function") {
      globalThis.onNet = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) return originalClientOnNet(eventName, callback);
        clientNetworkEvents.add(eventName);
        return originalClientOnNet(eventName, guardedClientHandler(eventName, callback));
      };
    }

    for (const localTriggerName of ["emit", "TriggerEvent"]) {
      const originalLocalTrigger = globalThis[localTriggerName];
      if (typeof originalLocalTrigger !== "function") continue;
      globalThis[localTriggerName] = function (eventName, ...args) {
        if (wailsRuntimeBootstrapPending()) return originalLocalTrigger(eventName, ...args);
        if (!wailsRuntimeExportsReady) return undefined;
        if (!validEventName(eventName)) return undefined;
        if (isCfxLocalExportEvent(eventName) || isIgnoredEvent(eventName)) {
          return originalLocalTrigger(eventName, ...args);
        }
        // Purely local events cannot reach a net-safe handler. Keep framework initialization
        // native even for manifest-declared external chunks; provenance remains mandatory only
        // when a local dispatch targets a network-registered event.
        if (!clientNetworkEvents.has(eventName)) return originalLocalTrigger(eventName, ...args);
        if (!managedCallerInfo(externalLocalSenderPattern)) return undefined;
        const nestedDispatch = localEventDispatchActive.has(eventName);
        if (clientNetworkEvents.has(eventName)) localEventDispatchActive.add(eventName);
        try {
          return originalLocalTrigger(eventName, ...args);
        } finally {
          if (!nestedDispatch) localEventDispatchActive.delete(eventName);
        }
      };
    }

    let installedEventAuthorizer = null;
    const installedEventAuthorizerProbeRetryMs = 250;
    let lastInstalledEventAuthorizerProbeAt = null;

    function acquireInstalledEventAuthorizer() {
      if (!wailsRuntimeExportsReady) return null;
      if (typeof installedEventAuthorizer === "function") return installedEventAuthorizer;
      // Wails can be earlier in server.cfg yet still be loading its client export while a
      // managed framework fires its first callback. Bound export probes to four per second while
      // calls continue over the server-owned bootstrap route.
      const now = installedEventNow();
      if (Number.isFinite(now) && Number.isFinite(lastInstalledEventAuthorizerProbeAt)
          && installedEventElapsed(now, lastInstalledEventAuthorizerProbeAt)
            < installedEventAuthorizerProbeRetryMs) return null;
      if (Number.isFinite(now)) lastInstalledEventAuthorizerProbeAt = now;
      try {
        const wailsExports = globalThis.exports && globalThis.exports.Wails;
        const authorizer = wailsExports
          && typeof wailsExports.RegisterInstalledEventBridge === "function"
          && wailsExports.RegisterInstalledEventBridge("js");
        if (typeof authorizer === "function") {
          installedEventAuthorizer = authorizer;
          lastInstalledEventAuthorizerProbeAt = null;
        }
      } catch (_) {}
      return installedEventAuthorizer;
    }

    function installedEventNow() {
      try {
        return typeof originalGetGameTimer === "function" ? originalGetGameTimer() : trustedDateNow();
      } catch (_) {
        return null;
      }
    }

    function authorizeInstalledServerEvent(eventName, args, caller = managedCallerInfo()) {
      if (!validEventName(eventName)) return false;
      const rpcName = installedRpcName(eventName, args);
      if (rpcName === false) return false;
      if (!caller) return false;
      const authorizer = acquireInstalledEventAuthorizer();
      // Pre-Wails calls have already taken the native route in the outer wrapper. From this point
      // onward exact provenance is mandatory; a proven caller alone may retain its route briefly
      // while the live provider finishes exposing the opaque bridge.
      if (typeof authorizer !== "function") return "pending";
      try { return authorizer(eventName, caller.file, caller.line, rpcName || ""); } catch (_) {
        // A Wails-only restart invalidates cached export closures in already-running resources.
        // Re-probe on the next call without dropping this resource's current startup event.
        installedEventAuthorizer = null;
        lastInstalledEventAuthorizerProbeAt = null;
        return "pending";
      }
    }

    function installedEventElapsed(now, queuedAt) {
      if (!Number.isFinite(now) || !Number.isFinite(queuedAt)) return 0;
      if (now >= queuedAt) return now - queuedAt;
      if (now <= 0xffffffff && queuedAt <= 0xffffffff) return 0x100000000 - queuedAt + now;
      return 0;
    }

    function dispatchInstalledServerEvent(record) {
      const trigger = record.trigger;
      if (record.latent) return trigger(record.eventName, record.bps, ...record.args);
      return trigger(record.eventName, ...record.args);
    }

    function authorizeAndDispatchInstalledServerEvent(record) {
      // Preserve FiveM's original route until Wails has delivered the session-bound bridge. Holding
      // framework startup requests behind their own player bootstrap causes "Awaiting scripts".
      // The server owns the synchronized switch and closes this lane once protection is ready.
      const bootstrapAuthorization = authorizeInstalledServerEvent(
        record.eventName,
        record.args,
        record.caller,
      );
      if (bootstrapAuthorization === true || bootstrapAuthorization === "pending") {
        return dispatchInstalledServerEvent(record);
      }
      return undefined;
    }

    // Cfx's emitNet is msgpack_pack plus a global lookup of TriggerServerEventInternal, so the
    // wrappers below are only one way in. A resource that packs its own payload and calls the raw
    // bridge never reached them, never registered a bridge intent, and its event was then refused by
    // the receiving handler's one-shot intent check. The wrappers mark the name they forward, so the
    // bridge wrappers further down leave a call this file already authorized alone and give every
    // other call the public API's decision. JS has no routing signature (that is Lua only), so the
    // payload is never rewritten.
    let routedBridgeEvent = null;
    const markRouted = (trigger) => function (eventName, ...rest) {
      const previous = routedBridgeEvent;
      routedBridgeEvent = eventName;
      try { return trigger(eventName, ...rest); } finally { routedBridgeEvent = previous; }
    };

    for (const triggerName of ["emitNet", "TriggerServerEvent"]) {
      const nativeTrigger = globalThis[triggerName];
      if (typeof nativeTrigger !== "function") continue;
      const originalTrigger = markRouted(nativeTrigger);
      globalThis[triggerName] = function (eventName, ...args) {
        if (wailsRuntimeBootstrapPending()) return originalTrigger(eventName, ...args);
        if (!wailsRuntimeExportsReady) return undefined;
        if (isIgnoredEvent(eventName)) return originalTrigger(eventName, ...args);
        const caller = managedCallerInfo();
        return authorizeAndDispatchInstalledServerEvent({
          eventName, args, caller, latent: false, trigger: originalTrigger,
        });
      };
    }
    const nativeLatentTrigger = globalThis.TriggerLatentServerEvent;
    if (typeof nativeLatentTrigger === "function") {
      const originalLatentTrigger = markRouted(nativeLatentTrigger);
      globalThis.TriggerLatentServerEvent = function (eventName, bps, ...args) {
        if (wailsRuntimeBootstrapPending()) return originalLatentTrigger(eventName, bps, ...args);
        if (!wailsRuntimeExportsReady) return undefined;
        if (isIgnoredEvent(eventName)) return originalLatentTrigger(eventName, bps, ...args);
        const caller = managedCallerInfo();
        return authorizeAndDispatchInstalledServerEvent({
          eventName, args, caller, latent: true, bps, trigger: originalLatentTrigger,
        });
      };
    }

    // The raw bridges. Same decision as the public API for a call this file did not forward itself:
    // untouched before Wails is ready and for ignored events, otherwise the caller must be a file of
    // this resource and the bridge intent must be accepted. The payload is forwarded as it came.
    for (const bridgeName of ["TriggerServerEventInternal", "TriggerLatentServerEventInternal"]) {
      const rawBridge = globalThis[bridgeName];
      if (typeof rawBridge !== "function") continue;
      globalThis[bridgeName] = function (eventName, ...rest) {
        if (typeof eventName !== "string" || eventName === routedBridgeEvent) {
          return rawBridge(eventName, ...rest);
        }
        if (wailsRuntimeBootstrapPending()) return rawBridge(eventName, ...rest);
        if (!wailsRuntimeExportsReady) return undefined;
        if (isIgnoredEvent(eventName)) return rawBridge(eventName, ...rest);
        const caller = managedCallerInfo();
        let args = [];
        // Only an RPC transport has a callback name to bind; installedRpcName answers null otherwise.
        if (installedRpcName(eventName, []) !== null && typeof globalThis.msgpack_unpack === "function") {
          try {
            const decoded = globalThis.msgpack_unpack(rest[0]);
            if (Array.isArray(decoded)) args = decoded;
          } catch (_) {}
        }
        const authorization = authorizeInstalledServerEvent(eventName, args, caller);
        if (authorization === true || authorization === "pending") return rawBridge(eventName, ...rest);
        return undefined;
      };
    }
  }

  const persistentObservationNatives = new Set([
    "NetworkStartSoloTutorialSession", "NetworkEndTutorialSession",
    "SetEntityVisible", "SetEntityAlpha", "ResetEntityAlpha", "SetEntityProofs",
    "SetEntityCanBeDamaged", "SetEntityInvincible", "SetPlayerInvincible",
    "SetPedCanRagdoll", "SetPedCanRagdollFromPlayerImpact", "NetworkSetInSpectatorMode",
    "NetworkSetInSpectatorModeExtended", "RenderScriptCams", "SetNightvision", "SetSeethrough",
    "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier", "SetVehicleCheatPowerIncrease",
    "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount", "SetVehicleHandlingFloat",
    "GiveWeaponToPed", "GiveDelayedWeaponToPed", "RemoveWeaponFromPed", "RemoveAllPedWeapons",
    "SetWeaponDamageModifier", "SetWeaponDamageModifierThisFrame", "N_0x4757f00bc6323cfe",
    "MumbleSetTalkerProximity", "NetworkSetTalkerProximity", "MumbleSetAudioOutputDistance",
  ]);

  function observationDetailKey(detail) {
    if (detail && typeof detail === "object") {
      try { return JSON.stringify(detail); } catch (_) { return "[unserializable]"; }
    }
    return `${typeof detail}:${String(detail)}`;
  }

  function observe(action, nativeName, target, detail) {
    if (!wailsRuntimeExportsReady) return;
    let now, observationKey, detailKey, previous;
    let observationFailed = false;
    let observationError;
    try {
      now = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
      if (action !== "entity") {
        observationKey = isServer && action === "movement" ? `${action}\0${nativeName}\0${target}` : `${action}\0${nativeName}`;
        detailKey = observationDetailKey(detail);
        previous = lastObservation.get(observationKey);
        const minimumInterval = persistentObservationNatives.has(nativeName) ? 1000 : 250;
        if (previous && previous.detail === detailKey && now >= previous.at
            && now - previous.at < minimumInterval) return;
      }
    } catch (error) {
      observationFailed = true;
      observationError = error;
    }
    // Duplicate observations need no Cfx export lookup. A missing export must still leave the
    // throttle untouched and suppress calculation errors, as it did before the lookup moved.
    const wailsExports = globalThis.exports && globalThis.exports.Wails;
    if (!wailsExports || typeof wailsExports.ObserveInstalledAction !== "function") return;
    if (observationFailed) throw observationError;
    if (action !== "entity") {
      if (previous) {
        previous.at = now;
        previous.detail = detailKey;
      } else {
        lastObservation.set(observationKey, { at: now, detail: detailKey });
      }
    }
    if (isServer) {
      if (action === "entity") {
        try { wailsExports.ObserveInstalledAction(nativeName, detail); } catch (_) {}
        return;
      }
      const playerId = Number(target);
      if (!Number.isSafeInteger(playerId) || playerId <= 0
          || typeof GetPlayerName !== "function" || GetPlayerName(playerId) == null) return;
      try { wailsExports.ObserveInstalledAction(nativeName, playerId, detail); } catch (_) {}
      return;
    }
    try { wailsExports.ObserveInstalledAction(nativeName, detail ?? target); } catch (_) {}
  }

  function playerPedTarget(entity) {
    if (isServer) {
      if (typeof IsPedAPlayer !== "function" || typeof NetworkGetEntityOwner !== "function"
          || !entity || !IsPedAPlayer(entity)) return null;
      return NetworkGetEntityOwner(entity);
    }
    return typeof PlayerPedId === "function" && entity === PlayerPedId() ? entity : null;
  }

  function playerTarget(player) {
    if (isServer) {
      const target = Number(player);
      return Number.isSafeInteger(target) && target > 0 ? target : null;
    }
    return typeof PlayerId === "function" && player === PlayerId() ? true : null;
  }

  function vehicleTarget(vehicle) {
    if (isServer) {
      if (typeof NetworkGetEntityOwner === "function" && vehicle) {
        const owner = Number(NetworkGetEntityOwner(vehicle));
        if (Number.isSafeInteger(owner) && owner > 0) return owner;
      }
      if (typeof GetPedInVehicleSeat !== "function") return null;
      return playerPedTarget(GetPedInVehicleSeat(vehicle, -1));
    }
    if (typeof PlayerPedId !== "function" || typeof GetVehiclePedIsIn !== "function") return null;
    const ped = PlayerPedId();
    return vehicle !== 0 && vehicle === GetVehiclePedIsIn(ped, false) ? vehicle : null;
  }

  // On the client Wails acts on exactly these observations (the server's witnesses and weapon
  // attributions, client.lua's script-camera tracking; its ProvenanceCheckedObservationNatives) and
  // dropped every other one, so only these natives get an observing wrapper there.
  const clientObservedNatives = new Set([
    "SetEntityCoords", "SetEntityCoordsNoOffset", "SetPedCoordsKeepVehicle", "SetPedIntoVehicle",
    "TaskWarpPedIntoVehicle", "StartPlayerTeleport", "SetPlayerModel", "SetEntityHealth", "ResurrectPed",
    "ReviveInjuredPed", "NetworkResurrectLocalPlayer", "GiveWeaponToPed", "GiveDelayedWeaponToPed",
    "SetRunSprintMultiplierForPlayer", "SetSwimMultiplierForPlayer", "SetPedMoveRateOverride",
    "CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams", "DestroyCam",
    "DestroyAllCams", "RenderScriptCams", "SetEntityInvincible", "SetPlayerInvincible", "SetEntityCanBeDamaged",
    "SetWeaponRecoilShakeAmplitude", "SetEntityProofs",
    "SetPedComponentVariation", "SetPedPropIndex", "ClearPedProp", "ClearAllPedProps",
    "SetPedRandomComponentVariation", "SetPedRandomProps", "SetPedDefaultComponentVariation",
    "SetVehicleNumberPlateText", "SetPedInfiniteAmmo", "SetPedInfiniteAmmoClip",
    "RestorePlayerStamina", "ResetPlayerStamina",
    "NetworkStartSoloTutorialSession", "NetworkEndTutorialSession",
    "SetEntityVisible", "SetEntityAlpha", "ResetEntityAlpha", "SetPedCanRagdoll",
    "NetworkSetInSpectatorMode", "NetworkSetInSpectatorModeExtended", "SetNightvision", "SetSeethrough",
    "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier", "SetVehicleCheatPowerIncrease",
    "SetVehicleEngineTorqueMultiplier", "SetVehicleHandlingFloat",
    "SetWeaponDamageModifier", "N_0x4757f00bc6323cfe",
    "MumbleSetTalkerProximity", "NetworkSetTalkerProximity",
    "RequestStreamedTextureDict",
    "FreezeEntityPosition", "SetEntityCollision", "SetVehicleTyresCanBurst",
    "SetPlayerWeaponDamageModifier", "SetPlayerMeleeWeaponDamageModifier",
    "SetPlayerWeaponDefenseModifier", "SetPlayerWeaponDefenseModifier_2",
    "SetPlayerMeleeWeaponDefenseModifier", "SetPlayerMaxArmour",
    "SetPedArmour", "AddArmourToPed", "SetPedMaxHealth", "SetEntityMaxHealth",
    "SetSuperJumpThisFrame", "SetVehicleFuelLevel", "SetVehicleCustomPrimaryColour",
    "AttachEntityToEntity", "DetachEntity", "SetEntityVelocity", "ApplyForceToEntity",
  ]);

  function wrap(name, action, predicate, detailResolver) {
    if (!isServer && !clientObservedNatives.has(name)) return;
    const original = globalThis[name];
    if (typeof original !== "function") return;
    globalThis[name] = function (...args) {
      let matches = false;
      try { matches = predicate ? predicate(...args) : true; } catch (_) {}
      if (matches) {
        let detail;
        try { detail = detailResolver ? detailResolver(...args) : undefined; } catch (_) {}
        observe(action, name, matches, detail);
      }
      return original(...args);
    };
  }

  function wrapEntityIntent(name, modelResolver) {
    // Entity intents are a server-side authority; a client one was never acted on.
    if (!isServer) return;
    const original = globalThis[name];
    if (typeof original !== "function") return;
    globalThis[name] = function (...args) {
      let model = null;
      try { model = modelResolver(...args); } catch (_) {}
      if (model !== null && model !== undefined) observe("entity", name, true, model);
      return original(...args);
    };
  }

  function entityModel(entity) {
    if (typeof GetEntityModel !== "function" || !entity) return null;
    return GetEntityModel(entity);
  }

  function vehicleStateDetail(vehicle, value) {
    let entityNetId = null;
    if (typeof NetworkGetNetworkIdFromEntity === "function" && vehicle) {
      try { entityNetId = Number(NetworkGetNetworkIdFromEntity(vehicle)); } catch (_) {}
    }
    return { entityNetId, value };
  }

  function coordinateDestination(entity, x, y, z) {
    x = Number(x); y = Number(y); z = Number(z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
    const detail = { x, y, z };
    if (!isServer && typeof GetVehiclePedIsIn === "function") {
      const ped = PlayerPedId();
      const vehicle = GetVehiclePedIsIn(ped, false);
      if (vehicle && (entity === ped || entity === vehicle)) {
        detail.vehicleNetId = vehicleStateDetail(vehicle).entityNetId;
      }
    }
    return detail;
  }
  function vehicleDestination(_ped, vehicle) {
    if (typeof GetEntityCoords !== "function" || !vehicle) return undefined;
    const coords = GetEntityCoords(vehicle);
    if (coords == null) return undefined;
    const x = Number(Array.isArray(coords) ? coords[0] : coords.x);
    const y = Number(Array.isArray(coords) ? coords[1] : coords.y);
    const z = Number(Array.isArray(coords) ? coords[2] : coords.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
    return { x, y, z, vehicleNetId: vehicleStateDetail(vehicle).entityNetId };
  }
  // A script moving the player's own vehicle moves the player with it (garage, interior, impound).
  // Server side only the driver counts: an empty car's network owner is just whoever stands nearby.
  function movedPlayerTarget(entity) {
    const target = playerPedTarget(entity);
    if (target || !entity) return target;
    if (!isServer) return vehicleTarget(entity);
    if (typeof GetPedInVehicleSeat !== "function") return null;
    return playerPedTarget(GetPedInVehicleSeat(entity, -1));
  }

  wrap("SetPedCoordsKeepVehicle", "movement", playerPedTarget, coordinateDestination);
  for (const name of ["SetPedIntoVehicle", "TaskWarpPedIntoVehicle"]) {
    wrap(name, "movement", playerPedTarget, vehicleDestination);
  }
  for (const name of ["SetEntityCoords", "SetEntityCoordsNoOffset"]) {
    wrap(name, "movement", movedPlayerTarget, coordinateDestination);
  }
  wrap("StartPlayerTeleport", "movement", playerTarget, coordinateDestination);
  if (!isServer) {
    wrap("NetworkStartSoloTutorialSession", "tutorial", undefined, () => true);
    wrap("NetworkEndTutorialSession", "tutorial", undefined, () => false);
  }
  wrap("SetPlayerModel", "appearance", playerTarget);
  wrap("SetVehicleNumberPlateText", "appearance", vehicleTarget);
  if (!isServer) wrap("SetDefaultVehicleNumberPlateTextPattern", "appearance");
  wrap("SetEntityVisible", "appearance", playerPedTarget, (_entity, toggle) => toggle);
  wrap("SetEntityAlpha", "appearance", playerPedTarget, (_entity, alpha) => alpha);
  wrap("ResetEntityAlpha", "appearance", playerPedTarget, () => false);
  wrap("SetPedCanRagdoll", "appearance", playerPedTarget, (_ped, toggle) => toggle);
  wrap("SetPedCanRagdollFromPlayerImpact", "appearance", playerPedTarget, (_ped, toggle) => toggle);
  // AntiChangeOutfit's witness: a resource dressing the player. Client-side only (client.lua), and
  // like the other JS hooks without a provenance flag.
  for (const name of [
    "SetPedComponentVariation", "SetPedPropIndex", "ClearPedProp", "ClearAllPedProps",
    "SetPedRandomComponentVariation", "SetPedRandomProps", "SetPedDefaultComponentVariation",
  ]) wrap(name, "appearance", playerPedTarget);
  for (const name of ["SetEntityHealth", "ResurrectPed", "ReviveInjuredPed"]) {
    wrap(name, "protection", playerPedTarget);
  }
  wrap("SetEntityProofs", "protection", playerPedTarget,
    (_entity, bulletProof, fireProof, explosionProof, collisionProof, meleeProof, steamProof, p7, drownProof) => ({
      bulletProof, fireProof, explosionProof, collisionProof, meleeProof, steamProof, p7, drownProof,
    }));
  wrap("SetEntityCanBeDamaged", "protection", playerPedTarget, (_entity, toggle) => toggle);
  wrap("SetEntityInvincible", "protection", playerPedTarget, (_entity, toggle) => toggle);
  if (!isServer) wrap("NetworkResurrectLocalPlayer", "protection");
  wrap("SetPlayerInvincible", "protection", playerTarget, (_player, toggle) => toggle);
  for (const name of ["RestorePlayerStamina", "ResetPlayerStamina"]) {
    wrap(name, "stamina", playerTarget);
  }
  if (!isServer) {
    for (const name of ["SetPedInfiniteAmmo", "SetPedInfiniteAmmoClip"]) {
      wrap(name, "weapon", playerPedTarget, (_ped, toggle, weapon) => ({ on: toggle === true || toggle === 1, weapon }));
    }
  }
  for (const name of [
    "SetVehicleFixed", "SetVehicleDeformationFixed", "SetVehicleEngineHealth", "SetVehicleBodyHealth",
    "SetVehiclePetrolTankHealth",
  ]) wrap(name, "vehicle", vehicleTarget);
  for (const name of [
    "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier", "SetVehicleCheatPowerIncrease",
    "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount",
  ]) wrap(name, "vehicle", vehicleTarget, vehicleStateDetail);
  wrap("SetVehicleHandlingFloat", "vehicle", vehicleTarget,
    (vehicle, _className, field, value) => ({ ...vehicleStateDetail(vehicle, value), field }));
  for (const name of [
    "AddAmmoToPed", "AddAmmoToPedByType", "AddPedAmmo", "RefillAmmoInstantly",
    "PedSkipNextReloading", "SetAmmoInClip", "SetPedAmmo", "SetPedAmmoByType",
  ]) {
    wrap(name, "weapon", playerPedTarget);
  }
  wrap("GiveWeaponToPed", "weapon", playerPedTarget, (_ped, weaponHash) => weaponHash);
  // Same first two parameters and the same meaning as GiveWeaponToPed; framework spawn loadouts
  // use it constantly, and without the hook those weapons were unattributed by construction.
  wrap("GiveDelayedWeaponToPed", "weapon", playerPedTarget, (_ped, weaponHash) => weaponHash);
  wrap("RemoveWeaponFromPed", "weapon", playerPedTarget, (_ped, weaponHash) => weaponHash);
  wrap("RemoveAllPedWeapons", "weapon", playerPedTarget, () => true);
  for (const [name, resolver] of [
    ["CreateObject", (model) => model],
    ["CreateObjectNoOffset", (model) => model],
    ["CreateVehicle", (model) => model],
    ["CreateVehicleServerSetter", (model) => model],
    ["CreatePed", (_pedType, model) => model],
    ["CreatePedInsideVehicle", (_vehicle, _pedType, model) => model],
    ["ClonePed", (ped) => entityModel(ped)],
    ["ClonePedEx", (ped) => entityModel(ped)],
  ]) wrapEntityIntent(name, resolver);
  if (!isServer) {
    for (const name of [
      "SetWeaponDamageModifier", "SetWeaponDamageModifierThisFrame", "N_0x4757f00bc6323cfe",
      "SetWeaponRecoilShakeAmplitude",
    ]) wrap(name, "weapon", undefined, (weaponHash, value) => ({ weaponHash, value }));
    wrap("CreateWeaponObject", "weapon");
    wrap("NetworkRegisterEntityAsNetworked", "entity");
    wrapEntityIntent("AddExplosion", (_x, _y, _z, explosionType) => explosionType);
    wrapEntityIntent("AddOwnedExplosion", (_ped, _x, _y, _z, explosionType) => explosionType);
    for (const name of [
      "StartNetworkedParticleFxLoopedOnEntity", "StartNetworkedParticleFxLoopedOnEntityBone",
      "StartNetworkedParticleFxNonLoopedAtCoord", "StartNetworkedParticleFxNonLoopedOnEntity",
      "StartNetworkedParticleFxNonLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedOnPedBone",
    ]) wrapEntityIntent(name, (effectName) => effectName);
    for (const name of [
      "CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams",
    ]) {
      const original = globalThis[name];
      if (typeof original !== "function") continue;
      globalThis[name] = function (cameraType, ...args) {
        const handle = original(cameraType, ...args);
        try { observe("camera", name, true, { handle, cameraType }); } catch (_) {}
        return handle;
      };
    }
    wrap("DestroyCam", "camera", undefined, (handle) => handle);
    wrap("DestroyAllCams", "camera");
    wrap("RenderScriptCams", "camera", undefined, (render, ease, easeTime) => ({
      toggle: render, ease, easeTime,
    }));
    wrap("NetworkSetInSpectatorMode", "camera", undefined, (toggle) => toggle);
    wrap("NetworkSetInSpectatorModeExtended", "camera", undefined, (toggle) => toggle);
    wrap("SetNightvision", "camera", undefined, (toggle) => toggle);
    wrap("SetSeethrough", "camera", undefined, (toggle) => toggle);
    for (const name of [
      "DisplayOnscreenKeyboard", "DisplayOnscreenKeyboardWithLongerInitialString", "UpdateOnscreenKeyboard",
      "SetMouseCursorActiveThisFrame", "ShowCursorThisFrame", "DisableAllControlActions",
      "DisableControlAction",
      "RequestScaleformMovie", "RequestScaleformMovie_2",
    ]) wrap(name, "ui");
    // Only the stock menu dictionaries are reported, each at most every 30 s.
    const menuTextureDicts = new Set(["commonmenu", "commonmenutu", "mpleaderboard", "mpinventory", "mplobby"]);
    const menuTextureSentAt = new Map();
    wrap("RequestStreamedTextureDict", "ui", (textureDict) => {
      if (typeof textureDict !== "string") return false;
      const name = textureDict.toLowerCase();
      if (!menuTextureDicts.has(name) || !wailsRuntimeExportsReady) return false;
      const now = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
      const last = menuTextureSentAt.get(name);
      if (last !== undefined && now >= last && now - last < 30000) return false;
      menuTextureSentAt.set(name, now);
      return true;
    }, (textureDict) => String(textureDict).toLowerCase());
    wrap("DrawSprite", "ui", undefined, (textureDict) => textureDict);
    wrap("CreateRuntimeTxd", "ui", undefined, (textureDict) => textureDict);
    for (const name of ["MumbleSetTalkerProximity", "NetworkSetTalkerProximity", "MumbleSetAudioOutputDistance"]) {
      wrap(name, "voice", undefined, (distance) => distance);
    }

    // States a script sets on the own ped, the own player or the vehicle it drives (see shared.lua). A
    // repeat of the same value inside a second stops here: scripts call these in loops.
    const steadySeen = new Map();
    function steady(key, target, value) {
      if (target === null || target === undefined || target === false) return null;
      const now = typeof originalGetGameTimer === "function" ? originalGetGameTimer() : 0;
      const seen = steadySeen.get(key);
      if (seen && seen.target === target && seen.value === value && now >= seen.at && now - seen.at < 1000) return null;
      steadySeen.set(key, { target, value, at: now });
      return target;
    }
    const stateFlag = (toggle) => (toggle === true || toggle === 1 ? 1 : 0);
    const vehicleFlagDetail = (vehicle, toggle) => vehicleStateDetail(vehicle, stateFlag(toggle));
    const vehicleHeldDetail = (vehicle) => vehicleStateDetail(vehicle, 1);
    for (const name of ["FreezeEntityPosition", "SetEntityCollision"]) {
      wrap(name, "appearance", (entity, toggle) => steady(`${name}:ped`, playerPedTarget(entity), stateFlag(toggle)),
        (_entity, toggle) => stateFlag(toggle));
      wrap(name, "appearance", (entity, toggle) => steady(`${name}:vehicle`, vehicleTarget(entity), stateFlag(toggle)),
        vehicleFlagDetail);
    }
    for (const name of ["SetEntityInvincible", "SetEntityCanBeDamaged"]) {
      wrap(name, "protection", (entity, toggle) => steady(`${name}:vehicle`, vehicleTarget(entity), stateFlag(toggle)),
        vehicleFlagDetail);
    }
    wrap("SetVehicleTyresCanBurst", "vehicle",
      (vehicle, toggle) => steady("SetVehicleTyresCanBurst:vehicle", vehicleTarget(vehicle), stateFlag(toggle)),
      vehicleFlagDetail);
    for (const name of [
      "SetPlayerWeaponDamageModifier", "SetPlayerMeleeWeaponDamageModifier", "SetPlayerWeaponDefenseModifier",
      "SetPlayerWeaponDefenseModifier_2", "SetPlayerMeleeWeaponDefenseModifier",
    ]) wrap(name, "weapon", (player, value) => steady(name, playerTarget(player), value), (_player, value) => value);
    wrap("SetPlayerMaxArmour", "protection",
      (player, value) => steady("SetPlayerMaxArmour", playerTarget(player), value), (_player, value) => value);
    for (const name of ["SetPedArmour", "AddArmourToPed", "SetPedMaxHealth", "SetEntityMaxHealth"]) {
      wrap(name, "protection", (entity, value) => steady(name, playerPedTarget(entity), value), (_entity, value) => value);
    }
    wrap("SetSuperJumpThisFrame", "stamina",
      (player) => steady("SetSuperJumpThisFrame", playerTarget(player), 1), () => true);
    let fuelHigh = false;
    wrap("SetVehicleFuelLevel", "vehicle", (vehicle, level) => {
      const high = typeof level === "number" && level > 150;
      if (!high && !fuelHigh) return null;
      const target = steady("SetVehicleFuelLevel", vehicleTarget(vehicle), high ? 1 : 0);
      if (target) fuelHigh = high;
      return target;
    }, vehicleStateDetail);
    wrap("SetVehicleCustomPrimaryColour", "vehicle",
      (vehicle) => steady("SetVehicleCustomPrimaryColour", vehicleTarget(vehicle), 1), vehicleHeldDetail);
    wrap("AttachEntityToEntity", "entity",
      (vehicle) => steady("vehicle-attached", vehicleTarget(vehicle), 1), vehicleHeldDetail);
    wrap("DetachEntity", "entity",
      (vehicle) => steady("vehicle-attached", vehicleTarget(vehicle), 0), (vehicle) => vehicleStateDetail(vehicle, 0));
    wrap("SetEntityVelocity", "stamina", (entity, x, y, z) => {
      if (typeof x !== "number" || typeof y !== "number" || typeof z !== "number" || x * x + y * y + z * z <= 90.25) return null;
      return steady("SetEntityVelocity", playerPedTarget(entity), 1);
    }, () => true);
    wrap("ApplyForceToEntity", "stamina",
      (entity) => steady("ApplyForceToEntity", playerPedTarget(entity), 1), () => true);

    // JavaScript counterpart of shared.lua's executor and thread guards. Reports go to ReportInstalledJsGuard,
    // which only logs to the dev console until client.lua enforces them (Trusted.ENFORCE_JS_GUARDS).
    const jsExecutorApiNames = [
      "MachoHookNative", "MachoUnhookNative", "MachoInjectResource", "MachoInjectResource2",
      "MachoInjectResource4", "MachoInjectResourceRaw", "MachoInjectThread", "MachoIsolatedInject",
      "MachoInjectJavaScript", "MachoResourceStop", "MachoResourceStart", "MachoResourceInjectable",
      "MachoBlockEvent", "MachoCreateDui", "MachoSendDuiMessage", "MachoWebRequest",
      "MachoLockLogger", "MachoMenuNotification", "MachoPremiumWriteMemoryAdress", "Macho9HookNative",
      "ambani",
    ];
    const jsGuardState = { reportedApis: new Set(), lastReportAt: new Map(), lastSampleAt: new Map() };
    function jsGuardNow() {
      try {
        return typeof originalGetGameTimer === "function" ? originalGetGameTimer() : trustedDateNow();
      } catch (_) { return null; }
    }
    function reportJsGuard(kind, name) {
      const now = jsGuardNow();
      const key = `${kind}\0${name}`;
      const last = jsGuardState.lastReportAt.get(key);
      if (typeof now === "number" && typeof last === "number" && now >= last && now - last < 5000) return;
      if (typeof now === "number") jsGuardState.lastReportAt.set(key, now);
      try {
        const wailsExports = globalThis.exports && globalThis.exports.Wails;
        if (wailsExports && typeof wailsExports.ReportInstalledJsGuard === "function") {
          wailsExports.ReportInstalledJsGuard(kind, name);
        }
      } catch (_) {}
    }
    function scanJsExecutorApis() {
      if (!wailsRuntimeExportsReady) return;
      for (const apiName of jsExecutorApiNames) {
        if (jsGuardState.reportedApis.has(apiName)) continue;
        let present = false;
        try {
          if (Object.prototype.hasOwnProperty.call(globalThis, apiName)) {
            const value = globalThis[apiName];
            present = apiName === "ambani"
              ? value !== null && typeof value === "object" && typeof value.InjectResource === "function"
              : value !== undefined;
          }
        } catch (_) {}
        if (!present) continue;
        jsGuardState.reportedApis.add(apiName);
        reportJsGuard("executor-api", apiName);
      }
    }
    // The first stack frame outside this file decides. A resource script is named @resource/file.js, the same
    // markers managedCallerInfo relies on; builtin frames carry no script location and are skipped.
    function jsCallerLooksInjected() {
      let stack = "";
      try { stack = String(new trustedError().stack || ""); } catch (_) { return false; }
      const lines = stack.replaceAll("\\", "/").split("\n");
      for (let index = 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (!/:\d+:\d+\)?\s*$/.test(line) || line.includes("Wails/stuff/shared/shared.js")) continue;
        return !(line.includes("@") || line.includes("citizen:/") || line.includes("node:")
          || line.includes("webpack"));
      }
      return false;
    }
    function jsSampleDue(key, minimumMs) {
      const now = jsGuardNow();
      if (typeof now !== "number") return true;
      const last = jsGuardState.lastSampleAt.get(key);
      if (typeof last === "number" && now >= last && now - last < minimumMs) return false;
      jsGuardState.lastSampleAt.set(key, now);
      return true;
    }

    let wailsAliveHeartbeat = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
    if (typeof globalThis.exports === "function") {
      globalThis.exports("WailsIsAlive", () => [true, wailsAliveHeartbeat]);
    }
    let jsGuardTick = 0;
    if (typeof setInterval === "function") {
      setInterval(() => {
        wailsAliveHeartbeat = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
        jsGuardTick += 1;
        if (jsGuardTick % 5 === 0) {
          try { scanJsExecutorApis(); } catch (_) {}
        }
      }, 1000);
    }
    // After the interval above, so this file's own timer is not judged. At most ten stack captures a second.
    // Read-only in some runtimes: this file is strict, the assignment throws there and must not abort the load.
    for (const timerName of ["setTick", "setInterval"]) {
      const originalTimer = globalThis[timerName];
      if (typeof originalTimer !== "function") continue;
      try {
        globalThis[timerName] = function (...args) {
          if (wailsRuntimeExportsReady) {
            try {
              if (jsSampleDue(timerName, 100) && jsCallerLooksInjected()) reportJsGuard(timerName);
            } catch (_) {}
          }
          return originalTimer(...args);
        };
      } catch (_) {}
    }
  }
}

if (isInstallerChild()) runInstallerChild();
else installRuntimeHooks();
