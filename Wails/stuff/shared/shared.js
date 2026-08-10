"use strict";

const INSTALLER_ARGUMENT = "--wails-install";
const MANAGED_BLOCK_START = "-- Wails shared integration (managed)";
const MANAGED_BLOCK_END = "-- /Wails shared integration";
const INSTALL_MARKER = "1";
const SHARED_LUA_PATH = "@Wails/stuff/shared/shared.lua";
const SHARED_JS_PATH = "@Wails/stuff/shared/shared.js";
const MAX_INSTALLER_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_COVERAGE_RESOURCES = 256;
const MAX_RESOURCE_SOURCE_FILES = 4096;
const MAX_RESOURCE_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_EVENT_CALLS_PER_RESOURCE = 128;
const MAX_RPC_CALLS_PER_RESOURCE = 64;
const MAX_COVERAGE_CALL_RECORDS = 512;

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

function scanResourceSecurityInventory(nodeFs, nodePath, nodeCrypto, resource, resourcePath, manifestPath) {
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

  for (const file of collected.files) {
    const inClient = clientReferences.some((reference) => scriptReferenceMatches(reference, file.relative));
    const inServer = serverReferences.some((reference) => scriptReferenceMatches(reference, file.relative));
    if (!inClient && !inServer) continue;
    let source;
    try { source = nodeFs.readFileSync(file.fullPath, "utf8"); }
    catch (_) { truncated = true; continue; }
    hash.update(file.relative).update("\0").update(source).update("\0");
    const runtime = file.relative.toLowerCase().endsWith(".lua") ? "lua" : "js";
    if (inClient) {
      const eventCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaOutgoingPatterns : jsOutgoingPatterns,
        MAX_EVENT_CALLS_PER_RESOURCE - outgoing.length);
      outgoing.push(...eventCalls);
      dynamicOutgoing += Math.max(0, countCallSites(source, outgoingAny) - eventCalls.length);
      const rpcCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaRpcOutgoingPatterns : jsRpcOutgoingPatterns,
        MAX_RPC_CALLS_PER_RESOURCE - rpcOutgoing.length);
      rpcOutgoing.push(...rpcCalls);
    }
    if (inServer) {
      const eventCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaHandlerPatterns : jsHandlerPatterns,
        MAX_EVENT_CALLS_PER_RESOURCE - handlers.length);
      handlers.push(...eventCalls);
      dynamicHandlers += Math.max(0, countCallSites(source, handlerAny) - eventCalls.length);
      const rpcCalls = collectLiteralCalls(source, file.relative, runtime,
        runtime === "lua" ? luaRpcHandlerPatterns : jsRpcHandlerPatterns,
        MAX_RPC_CALLS_PER_RESOURCE - rpcHandlers.length);
      rpcHandlers.push(...rpcCalls);
    }
    if (outgoing.length >= MAX_EVENT_CALLS_PER_RESOURCE || handlers.length >= MAX_EVENT_CALLS_PER_RESOURCE
        || rpcOutgoing.length >= MAX_RPC_CALLS_PER_RESOURCE || rpcHandlers.length >= MAX_RPC_CALLS_PER_RESOURCE) {
      truncated = true;
    }
  }
  hash.update(removeManagedManifestEntries(nodeFs.readFileSync(manifestPath, "utf8")).content);
  return {
    sourceHash: hash.digest("hex"), outgoing, handlers, rpcOutgoing, rpcHandlers,
    dynamicOutgoing: Math.min(4096, dynamicOutgoing),
    dynamicHandlers: Math.min(4096, dynamicHandlers),
    truncated,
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
    .filter((line) => !managedPath.test(line) && !/^\s*wails_shared_integration\s+['"][^'"]*['"]\s*,?\s*$/i.test(line))
    .join(newline);
  cleaned = cleaned.replace(new RegExp(`${newline}{3,}`, "g"), `${newline}${newline}`);
  return { content: cleaned.replace(/^\s*(?:\r?\n)+/, ""), newline };
}

function buildManagedManifest(source, needsLua, needsJs) {
  const { content, newline } = removeManagedManifestEntries(source);
  if (!needsLua && !needsJs) return content;
  const lines = [
    MANAGED_BLOCK_START,
    `wails_shared_integration '${INSTALL_MARKER}'`,
  ];
  if (needsLua) lines.push(`shared_script '${SHARED_LUA_PATH}'`);
  if (needsJs) lines.push(`shared_script '${SHARED_JS_PATH}'`);
  lines.push(MANAGED_BLOCK_END, "");
  return `${lines.join(newline)}${content}`;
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
  const uninstall = input.mode === "uninstall";
  const ignored = Array.isArray(input.ignoredResources) ? input.ignoredResources : [];
  if (ignored.length > 256) throw new Error("ignored_resources_too_large");
  const ignoredResources = new Set();
  for (const value of ignored) {
    const name = normalizeInstallerResourceName(value);
    if (!name) throw new Error("invalid_ignored_resource");
    ignoredResources.add(name.toLowerCase());
  }
  if (!Array.isArray(input.resources) || input.resources.length > 2048) {
    throw new Error("invalid_resource_inventory");
  }

  const summary = {
    installed: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0, errors: [],
    coverage: {
      version: 1,
      totals: { total: 0, instrumented: 0, ignored: 0, escrow: 0, unsupported: 0, failed: 0, dynamic: 0 },
      resources: [],
      truncated: false,
    },
  };
  let coverageCallRecords = 0;
  const pushCoverage = (entry) => {
    summary.coverage.totals.total += 1;
    if (entry.status === "instrumented") summary.coverage.totals.instrumented += 1;
    else if (entry.status === "ignored") summary.coverage.totals.ignored += 1;
    else if (entry.status === "escrow") summary.coverage.totals.escrow += 1;
    else if (entry.status === "unsupported" || entry.status === "uninstalled") summary.coverage.totals.unsupported += 1;
    else if (entry.status === "failed") summary.coverage.totals.failed += 1;
    if (entry.dynamicOutgoing > 0 || entry.dynamicHandlers > 0) summary.coverage.totals.dynamic += 1;
    if (summary.coverage.resources.length < MAX_COVERAGE_RESOURCES) {
      const bounded = { ...entry };
      for (const field of ["outgoing", "handlers", "rpcOutgoing", "rpcHandlers"]) {
        const values = Array.isArray(entry[field]) ? entry[field] : [];
        const remaining = Math.max(0, MAX_COVERAGE_CALL_RECORDS - coverageCallRecords);
        bounded[field] = values.slice(0, remaining);
        coverageCallRecords += bounded[field].length;
        if (bounded[field].length !== values.length) bounded.truncated = true;
      }
      summary.coverage.resources.push(bounded);
    } else summary.coverage.truncated = true;
  };
  for (const resource of input.resources) {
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
          dynamicOutgoing: 0, dynamicHandlers: 0, truncated: true,
        });
        continue;
      }
      if (nodeFs.existsSync(nodePath.join(resourcePath, ".fxap"))) {
        summary.skipped += 1;
        pushCoverage({
          name, status: "escrow", lua: resource.hasLua === true, js: resource.hasJs === true,
          sourceHash: "unavailable", outgoing: [], handlers: [], rpcOutgoing: [], rpcHandlers: [],
          dynamicOutgoing: 0, dynamicHandlers: 0, truncated: true,
        });
        continue;
      }
      const original = nodeFs.readFileSync(manifestPath, "utf8");
      const ignoredResource = resource.ignore === true || ignoredResources.has(name.toLowerCase());
      const needsLua = !uninstall && !ignoredResource && resource.hasLua === true;
      const needsJs = !uninstall && !ignoredResource && resource.hasJs === true;
      const scan = scanResourceSecurityInventory(nodeFs, nodePath, nodeCrypto, resource, resourcePath, manifestPath);
      const status = uninstall
        ? "uninstalled"
        : ignoredResource ? "ignored" : needsLua || needsJs ? "instrumented" : "unsupported";
      pushCoverage({
        name,
        status,
        lua: resource.hasLua === true,
        js: resource.hasJs === true,
        ...scan,
      });
      const next = buildManagedManifest(original, needsLua, needsJs);
      if (next === original) {
        summary.unchanged += 1;
        continue;
      }
      const hadManagedEntry = /@Wails\/stuff\//i.test(original) || /wails_shared_integration/i.test(original);
      replaceFileWithRollback(nodeFs, nodePath, manifestPath, next);
      if (ignoredResource || (!needsLua && !needsJs)) summary.removed += 1;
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
          dynamicOutgoing: 0, dynamicHandlers: 0, truncated: true,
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
      sourceHash: entry.sourceHash,
      outgoing: [...entry.outgoing].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      handlers: [...entry.handlers].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      rpcOutgoing: [...entry.rpcOutgoing].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      rpcHandlers: [...entry.rpcHandlers].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      dynamicOutgoing: entry.dynamicOutgoing,
      dynamicHandlers: entry.dynamicHandlers,
      truncated: entry.truncated,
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
  const lastObservation = new Map();
  const currentResourceName = typeof GetCurrentResourceName === "function" ? GetCurrentResourceName() : "";

function validEventName(eventName) {
  return typeof eventName === "string" && eventName.length >= 1 && eventName.length <= 160
    && !/[\0\r\n]/.test(eventName);
}

// Match WaveShield's native-route exclusions for FiveM bootstrap and control-plane events. These
// events must be able to initialize map/session/spawn state before protected business traffic.
const ignoredEventExact = new Set([
  "ox_lib:validateCallback",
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
  "__cfx_export_Wails_",
  "__cfx_export_WaveShield_",
  "__cfx_internal:",
  "__cfx_nui:",
  "txaLogger:",
  "txsv:",
  "baseevents:",
  "mapmanager:",
  "pmc__callback_retval:",
  "_WS:webrtc:",
];

function isIgnoredEvent(eventName) {
  return validEventName(eventName) && (ignoredEventExact.has(eventName)
    || ignoredEventPrefixes.some((prefix) => eventName.startsWith(prefix)));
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
    const networkEvents = new Set();
    const validatedDispatchTick = new Map();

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
          const entries = Array.isArray(value) ? value.map((child, index) => [index, child]) : Object.entries(value);
          if (entries.length > 256) { valid = false; seen.delete(value); return; }
          for (const [key, child] of entries) {
            visit(key, level + 1);
            visit(child, level + 1);
            if (bytes > 65536) { valid = false; break; }
          }
          seen.delete(value);
        } else valid = false;
        if (bytes > 65536) valid = false;
      }
      for (const value of args) visit(value, 1);
      return { count: args.length, bytes, depth, valid };
    }

    function guardedHandler(eventName, callback) {
      if (typeof callback !== "function") return callback;
      return function (...args) {
        const sender = Number(globalThis.source);
        if (Number.isSafeInteger(sender) && sender > 0 && networkEvents.has(eventName)) {
          const now = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
          const cacheKey = `${sender}\0${eventName}`;
          if (validatedDispatchTick.get(cacheKey) !== now) {
            let allowed = false;
            try {
              const wailsExports = globalThis.exports && globalThis.exports.Wails;
              const payload = describePayload(args);
              payload.rpcName = installedRpcName(eventName, args);
              allowed = Boolean(wailsExports
                && typeof wailsExports.ConsumeInstalledServerEvent === "function"
                && wailsExports.ConsumeInstalledServerEvent(eventName, sender, "js", payload) === true);
            } catch (_) {}
            if (!allowed) return undefined;
            validatedDispatchTick.set(cacheKey, now);
          }
        }
        return callback(...args);
      };
    }

    const originalAddEventHandler = globalThis.AddEventHandler;
    if (typeof originalAddEventHandler === "function") {
      globalThis.AddEventHandler = function (eventName, callback) {
        return originalAddEventHandler(eventName, validEventName(eventName) && !isIgnoredEvent(eventName)
          ? guardedHandler(eventName, callback)
          : callback);
      };
    }

    for (const registerName of ["RegisterNetEvent", "RegisterServerEvent"]) {
      const originalRegister = globalThis[registerName];
      if (typeof originalRegister !== "function") continue;
      globalThis[registerName] = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) return originalRegister(eventName, callback);
        networkEvents.add(eventName);
        const registration = originalRegister(eventName);
        if (typeof callback === "function" && typeof originalAddEventHandler === "function") {
          return originalAddEventHandler(eventName, guardedHandler(eventName, callback));
        }
        return registration;
      };
    }

    const originalOnNet = globalThis.onNet;
    if (typeof originalOnNet === "function") {
      globalThis.onNet = function (eventName, callback) {
        if (!validEventName(eventName) || isIgnoredEvent(eventName)) return originalOnNet(eventName, callback);
        networkEvents.add(eventName);
        return originalOnNet(eventName, guardedHandler(eventName, callback));
      };
    }
  } else {
    const clientNetworkEvents = new Set();
    const localEventDispatchActive = new Set();

    function managedCallerInfo() {
      if (!currentResourceName) return null;
      let stack = "";
      try { stack = String(new trustedError().stack || ""); } catch (_) { return null; }
      const normalized = stack.replaceAll("\\", "/");
      for (const line of normalized.split("\n")) {
        const markers = [`@${currentResourceName}/`, `/${currentResourceName}/`];
        for (const marker of markers) {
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

    function trustedCfxExportLookup(eventName) {
      if (!validEventName(eventName) || !eventName.startsWith("__cfx_export_")) return false;
      let stack = "";
      try { stack = String(new trustedError().stack || "").replaceAll("\\", "/"); } catch (_) { return false; }
      // FiveM's V8 export proxy resolves legacy exports through emit() at main.js:588.
      return /citizen:\/scripting\/v8\/main\.js:588(?::\d+)?\)?(?:\s|$)/.test(stack);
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

    function guardedClientHandler(eventName, callback) {
      if (typeof callback !== "function") return callback;
      return function (...args) {
        if (clientNetworkEvents.has(eventName)
            && !authoritativeServerCallback()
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
        if (!validEventName(eventName)) return undefined;
        if (isIgnoredEvent(eventName)) return originalLocalTrigger(eventName, ...args);
        if (!managedCallerInfo() && !trustedCfxExportLookup(eventName)) return undefined;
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
    let nextInstalledEventAuthorizerProbeAt = 0;

    function acquireInstalledEventAuthorizer() {
      if (typeof installedEventAuthorizer === "function") return installedEventAuthorizer;
      // Wails can be earlier in server.cfg yet still be loading its client export while a
      // managed framework fires its first callback. Do not let every queued event hammer the
      // export; a bounded 250ms retry is sufficient for resource bootstrap.
      const now = installedEventNow();
      if (Number.isFinite(now) && now < nextInstalledEventAuthorizerProbeAt) return null;
      if (Number.isFinite(now)) nextInstalledEventAuthorizerProbeAt = now + installedEventAuthorizerProbeRetryMs;
      try {
        const wailsExports = globalThis.exports && globalThis.exports.Wails;
        const authorizer = wailsExports
          && typeof wailsExports.RegisterInstalledEventBridge === "function"
          && wailsExports.RegisterInstalledEventBridge("js");
        if (typeof authorizer === "function") {
          installedEventAuthorizer = authorizer;
          nextInstalledEventAuthorizerProbeAt = 0;
        }
      } catch (_) {}
      return installedEventAuthorizer;
    }

    function installedEventNow() {
      try {
        return typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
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
      // The Wails export may not exist for the first few client frames. This is an expected
      // bootstrap state for a validated managed call, not a policy denial.
      if (typeof authorizer !== "function") return "pending";
      try { return authorizer(eventName, caller.file, caller.line, rpcName || ""); } catch (_) { return false; }
    }

    for (const triggerName of ["emitNet", "TriggerServerEvent"]) {
      const originalTrigger = globalThis[triggerName];
      if (typeof originalTrigger !== "function") continue;
      globalThis[triggerName] = function (eventName, ...args) {
        if (isIgnoredEvent(eventName)) return originalTrigger(eventName, ...args);
        const caller = managedCallerInfo();
        const authorization = authorizeInstalledServerEvent(eventName, args, caller);
        if (authorization === true || authorization === "pending") return originalTrigger(eventName, ...args);
        return undefined;
      };
    }
    const originalLatentTrigger = globalThis.TriggerLatentServerEvent;
    if (typeof originalLatentTrigger === "function") {
      globalThis.TriggerLatentServerEvent = function (eventName, bps, ...args) {
        if (isIgnoredEvent(eventName)) return originalLatentTrigger(eventName, bps, ...args);
        const caller = managedCallerInfo();
        const authorization = authorizeInstalledServerEvent(eventName, args, caller);
        if (authorization === true || authorization === "pending") {
          return originalLatentTrigger(eventName, bps, ...args);
        }
        return undefined;
      };
    }
  }

  function observe(action, nativeName, target, detail) {
    const wailsExports = globalThis.exports && globalThis.exports.Wails;
    if (!wailsExports || typeof wailsExports.ObserveInstalledAction !== "function") return;
    const now = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
    if (action !== "entity") {
      const previous = lastObservation.get(action) || 0;
      if (now >= previous && now - previous < 250) return;
      lastObservation.set(action, now);
    }
    if (isServer) {
      if (action === "entity") {
        try { wailsExports.ObserveInstalledAction(nativeName, detail); } catch (_) {}
        return;
      }
      const playerId = Number(target);
      if (!Number.isSafeInteger(playerId) || playerId <= 0
          || typeof GetPlayerName !== "function" || GetPlayerName(playerId) == null) return;
      try { wailsExports.ObserveInstalledAction(nativeName, playerId); } catch (_) {}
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

  function wrap(name, action, predicate) {
    const original = globalThis[name];
    if (typeof original !== "function") return;
    globalThis[name] = function (...args) {
      let matches = false;
      try { matches = predicate ? predicate(...args) : true; } catch (_) {}
      if (matches) observe(action, name, matches);
      return original(...args);
    };
  }

  function wrapEntityIntent(name, modelResolver) {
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

  for (const name of ["SetEntityCoords", "SetEntityCoordsNoOffset", "SetPedCoordsKeepVehicle", "SetPedIntoVehicle", "TaskWarpPedIntoVehicle"]) {
    wrap(name, "movement", playerPedTarget);
  }
  wrap("StartPlayerTeleport", "movement", playerTarget);
  wrap("SetPlayerModel", "appearance", playerTarget);
  wrap("SetVehicleNumberPlateText", "appearance", vehicleTarget);
  if (!isServer) wrap("SetDefaultVehicleNumberPlateTextPattern", "appearance");
  wrap("SetEntityVisible", "appearance", playerPedTarget);
  for (const name of ["SetEntityHealth", "ResurrectPed", "ReviveInjuredPed", "SetEntityProofs", "SetEntityCanBeDamaged", "SetEntityInvincible"]) {
    wrap(name, "protection", playerPedTarget);
  }
  if (!isServer) wrap("NetworkResurrectLocalPlayer", "protection");
  wrap("SetPlayerInvincible", "protection", playerTarget);
  for (const name of ["RestorePlayerStamina", "ResetPlayerStamina"]) {
    wrap(name, "stamina", playerTarget);
  }
  for (const name of [
    "SetVehicleFixed", "SetVehicleDeformationFixed", "SetVehicleEngineHealth", "SetVehicleBodyHealth",
    "SetVehiclePetrolTankHealth", "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier",
    "SetVehicleCheatPowerIncrease", "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount",
    "SetVehicleHandlingFloat",
  ]) wrap(name, "vehicle", vehicleTarget);
  for (const name of [
    "AddAmmoToPed", "AddAmmoToPedByType", "AddPedAmmo", "RefillAmmoInstantly",
    "PedSkipNextReloading", "SetAmmoInClip", "SetPedAmmo", "SetPedAmmoByType",
    "GiveWeaponToPed", "RemoveAllPedWeapons", "RemoveWeaponFromPed",
  ]) {
    wrap(name, "weapon", playerPedTarget);
  }
  for (const [name, resolver] of [
    ["CreateObject", (model) => model],
    ["CreateObjectNoOffset", (model) => model],
    ["CreateVehicle", (model) => model],
    ["CreatePed", (_pedType, model) => model],
    ["CreatePedInsideVehicle", (_vehicle, _pedType, model) => model],
    ["ClonePed", (ped) => entityModel(ped)],
    ["ClonePedEx", (ped) => entityModel(ped)],
  ]) wrapEntityIntent(name, resolver);
  if (!isServer) {
    for (const name of [
      "SetWeaponDamageModifier", "SetWeaponDamageModifierThisFrame", "N_0x4757f00bc6323cfe",
      "CreateWeaponObject",
    ]) wrap(name, "weapon");
    wrap("NetworkRegisterEntityAsNetworked", "entity");
    for (const name of [
      "StartNetworkedParticleFxLoopedOnEntity", "StartNetworkedParticleFxLoopedOnEntityBone",
      "StartNetworkedParticleFxNonLoopedAtCoord", "StartNetworkedParticleFxNonLoopedOnEntity",
      "StartNetworkedParticleFxNonLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedOnPedBone",
    ]) wrapEntityIntent(name, (effectName) => effectName);
    for (const name of [
      "CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams", "DestroyCam",
      "DestroyAllCams", "RenderScriptCams",
    ]) wrap(name, "camera");
    for (const name of ["NetworkSetInSpectatorMode", "NetworkSetInSpectatorModeExtended"]) {
      wrap(name, "camera", (toggle) => toggle === true || toggle === 1);
    }
    for (const name of [
      "DisplayOnscreenKeyboard", "DisplayOnscreenKeyboardWithLongerInitialString", "UpdateOnscreenKeyboard",
      "SetMouseCursorActiveThisFrame", "ShowCursorThisFrame", "DisableAllControlActions",
      "DisableControlAction", "RequestStreamedTextureDict", "DrawSprite", "CreateRuntimeTxd",
      "RequestScaleformMovie", "RequestScaleformMovie_2",
    ]) wrap(name, "ui");
    for (const name of ["MumbleSetTalkerProximity", "NetworkSetTalkerProximity", "MumbleSetAudioOutputDistance"]) {
      wrap(name, "voice");
    }
  }
}

if (isInstallerChild()) runInstallerChild();
else installRuntimeHooks();
