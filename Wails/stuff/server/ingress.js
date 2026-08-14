const http = require('node:http');
const https = require('node:https');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
// FXServer executes bundled resource scripts in the global context instead of Node's CommonJS
// wrapper. Node 22 already exposes a getter-only `globalThis.crypto` (Web Crypto), so a top-level
// `var crypto = require(...)` emitted by esbuild silently keeps that global object and has no
// `randomBytes`. Use a collision-proof binding name for the classic Node crypto module.
const nodeCrypto = require('node:crypto');

// Production builds embed the exact lockfile-resolved, pure-JS ws implementation into this one
// ingress.js artifact before js-confuser runs. There is intentionally no global-WebSocket or dummy
// fallback: both would silently change the authenticated upgrade implementation and the global
// variant cannot attach the required Cloudflare identity headers. This literal require is the
// build-time bundler entrypoint; running the raw source checkout remains a development-only path.
const WebSocket = require('ws');
const websocketSupportsHeaders = true;

// Hardcoded, NOT a convar — customers only ever receive the pre-built, obfuscated resource, so the
// ingress endpoint is baked in at build time (no server.cfg knob to fat-finger or tamper with).
// This production endpoint is part of the shipped resource and must not be overridden through
// server.cfg.
const ingressUrl = 'https://ingress.wailsac.eu';
const wsUrl = ingressUrl.replace(/^http/, 'ws');
// Cloudflare's machine-ingress allow rule recognises the same client identity used by the
// previous Wails resource. Keep these headers on BOTH the HTTP auth request and the WebSocket
// upgrade; otherwise auth can succeed while the subsequent /ws handshake is challenged.
const ingressHeaders = Object.freeze({
    'User-Agent': 'WAILSONTOPBABY',
    'X-Wails-Verify': '1'
});
const AUTH_PROTOCOL_VERSION = 4;
const POLICY_SCHEMA_VERSION = 1;
const AUTH_CAPABILITIES = Object.freeze([
    'installation-ed25519-v1',
    'policy-over-websocket-v1',
    'signed-update-only-v1',
    'evidence-one-shot-v1'
]);
const LEGACY_INSTALLATION_PRIVATE_KEY_KVP = 'wails:ingress-installation-private-key-v1';
const INSTALLATION_IDENTITY_KVP = Object.freeze({
    current: 'wails:ingress-installation-identity-current-v2',
    candidate: 'wails:ingress-installation-identity-candidate-v2'
});
const INSTALLATION_IDENTITY_STORAGE_VERSION = 2;
const INSTALLATION_IDENTITY_SHARE_ID_PATTERN = /^[a-f0-9]{32}$/;
const INSTALLATION_IDENTITY_MAX_RECORD_BYTES = 2048;
const INSTALLATION_IDENTITY_MAX_PRIVATE_DER_BYTES = 128;

let socket = null;
let sessionInfo = null;
let activeConnectAttempt = null;
const MAX_BUFFERED_PRECOMMIT_PUSHES = 64;
const MAX_BUFFERED_PRECOMMIT_PUSH_BYTES = 2 * 1024 * 1024;
const MAX_AUTH_RESPONSE_BYTES = 16 * 1024;
const MAX_CONNECTED_MESSAGE_BYTES = 64 * 1024;
const AUTH_REQUEST_TIMEOUT_MS = 8000;
const AUTH_RATE_LIMIT_DEFAULT_RETRY_MS = 15000;
const AUTH_RATE_LIMIT_MAX_RETRY_MS = 5 * 60 * 1000;
const EVIDENCE_UPLOAD_PROTOCOL_HEADER = 'x-wails-evidence-upload';
const EVIDENCE_UPLOAD_PROTOCOL_ONE_SHOT_V1 = 'one-shot-v1';
const MAX_INGRESS_WS_MESSAGE_BYTES = 3 * 1024 * 1024;
const MAX_DOWNSTREAM_PUSH_BYTES = 128 * 1024;
const MAX_PENDING_ACKS = 128;
const RESERVED_CRITICAL_ACKS = 24;
const MAX_OUTBOUND_REQUEST_BYTES = 512 * 1024;
// Integrity carries only one SHA-256 digest per fixed runtime file. Keep its dedicated ceiling
// tight so a compromised licensed resource cannot turn this boot-only path back into a bulk upload.
const MAX_REPORT_INTEGRITY_REQUEST_BYTES = 16 * 1024;
const MAX_INTEGRITY_FILE_BYTES = 25 * 1024 * 1024;
const MAX_OUTBOUND_UNACKNOWLEDGED_BYTES = 16 * 1024;
const MAX_SOCKET_BUFFERED_BYTES = 2 * 1024 * 1024;
const MAX_ACTIVE_EVIDENCE_CAPTURES = 4;
const MAX_EVIDENCE_CAPTURE_BYTES = 1 * 1024 * 1024;
const MAX_EVIDENCE_CHUNK_BYTES = 64 * 1024;
const MAX_EVIDENCE_CAPTURE_CHUNKS = 16;
const MAX_EVIDENCE_CAPTURE_AGE_MS = 90_000;
const MAX_EVIDENCE_SPOOL_ENTRIES = 205;
const MAX_EVIDENCE_SPOOL_BYTES = 256 * 1024 * 1024;
const EVIDENCE_INCOMPLETE_TTL_MS = 15 * 60 * 1000;
const EVIDENCE_ORPHAN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVIDENCE_UPLOAD_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_UPDATE_BUNDLE_FILES = 250;
const MAX_UPDATE_BUNDLE_BASE64_BYTES = 2_700_000;
const CRITICAL_ACK_TIMEOUT_MS = Object.freeze({
    heartbeat: 9000,
    ban: 9000,
    unban: 9000,
    getBans: 9000,
    getPolicy: 9000,
    getUpdate: 14000,
    reportIntegrity: 14000,
    evidenceUpload: 30000,
    blacklist: 9000,
});
const pendingById = new Map();
const localEvidenceCaptures = new Map();
const localEvidenceUploads = new Map();
const outboundRequestPrefix = nodeCrypto.randomBytes(12).toString('hex');
const resourceBootId = nodeCrypto.randomBytes(32).toString('hex');
let outboundRequestCounter = 0n;
const ALLOWED_DOWNSTREAM_PUSH_TYPES = new Set([
    'configuration:update',
    'webrtc:start_stream_request',
    'webrtc:offer',
    'webrtc:ice_candidate_remote',
    'webrtc:stop_stream',
    'player:ban',
    'player:watchNatives',
    'console:execute',
]);

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value, allowed) {
    return isPlainObject(value) && Object.keys(value).every((key) => allowed.has(key));
}

function validRequestId(value) {
    return typeof value === 'string'
        && value.length >= 1
        && value.length <= 128
        && /^[a-z0-9-]+$/.test(value);
}

const RUNTIME_BOOLEAN_SETTING_KEYS = new Set([
    'EnableBans',
    'BanIpAddress',
    'LogConnectionsToConsole',
    'LogOnConnect',
    'LogOnDisconnect',
    'AntiVPN',
    'AntiXSSInjections',
    'AntiConnectionDupe',
    'RequireDiscord',
    'RequireAlphanumericName',
    'EnableAntiBackdoors',
    'StopServerWhenDetected',
    'AutoClientLoader',
]);
const RUNTIME_SETTING_KEYS = new Set([
    ...RUNTIME_BOOLEAN_SETTING_KEYS,
    'BanDuration',
    'BanMessage',
    'CommandPrefix',
    'IgnoredScripts',
]);
const ROLLING_RUNTIME_SETTING_KEYS = new Set([
    ...RUNTIME_SETTING_KEYS,
    'DisableBypassesForAdmins',
]);

function validRuntimeSettings(value) {
    const keyCount = isPlainObject(value) ? Object.keys(value).length : 0;
    return hasOnlyKeys(value, ROLLING_RUNTIME_SETTING_KEYS)
        && keyCount >= RUNTIME_SETTING_KEYS.size - 1
        && keyCount <= ROLLING_RUNTIME_SETTING_KEYS.size
        && [...RUNTIME_BOOLEAN_SETTING_KEYS].every((key) =>
            key === 'AutoClientLoader'
                ? value[key] === undefined || typeof value[key] === 'boolean'
                : typeof value[key] === 'boolean')
        && Number.isSafeInteger(value.BanDuration)
        && value.BanDuration >= 0
        && value.BanDuration <= 36500
        && typeof value.BanMessage === 'string'
        && value.BanMessage.length >= 1
        && value.BanMessage.length <= 512
        && typeof value.CommandPrefix === 'string'
        && value.CommandPrefix.length >= 1
        && value.CommandPrefix.length <= 16
        && Array.isArray(value.IgnoredScripts)
        && value.IgnoredScripts.length <= 256
        && value.IgnoredScripts.every((entry) =>
            typeof entry === 'string' && entry.length >= 1 && entry.length <= 128)
        && (value.DisableBypassesForAdmins === undefined
            || typeof value.DisableBypassesForAdmins === 'boolean');
}

// Rollout compatibility: a resource may be updated before ingress-api. The previous policy
// contract has no legacyDetectionPolicy field, while the new contract carries one complete object.
// Accept absence here (server.lua supplies a disabled-only fallback), but keep a received object
// tightly bounded before it crosses the JS -> Lua bridge. Lua performs the exact key/schema check.
function validLegacyDetectionPolicy(value) {
    if (value === undefined) return true;
    if (!isPlainObject(value) || Object.keys(value).length > 64) return false;
    return Object.entries(value).every(([key, entry]) => {
        if (key.length < 1 || key.length > 64) return false;
        if (typeof entry === 'boolean') return true;
        if (typeof entry === 'number') {
            return Number.isFinite(entry) && entry >= -2147483648 && entry <= 4294967295;
        }
        if (typeof entry === 'string') return entry.length <= 256;
        if (!Array.isArray(entry) || entry.length > 512) return false;
        return entry.every((item) =>
            (typeof item === 'string' && item.length >= 1 && item.length <= 128)
            || (Number.isSafeInteger(item) && item >= -2147483648 && item <= 4294967295));
    });
}

function validPolicySnapshot(value) {
    if (!isPlainObject(value)
        || !Number.isSafeInteger(value.policyRevision)
        || value.policyRevision < 1
        || value.policyRevision > 2147483647
        || typeof value.gameplayProofEnabled !== 'boolean'
        || !isPlainObject(value.configuration)
        || Object.keys(value.configuration).length > 128
        || Object.entries(value.configuration).some(([key, enabled]) =>
            key.length < 1 || key.length > 64 || typeof enabled !== 'boolean')
        || !validRuntimeSettings(value.runtimeSettings)
        || !validLegacyDetectionPolicy(value.legacyDetectionPolicy)) {
        return false;
    }
    return true;
}

function validAuthResponse(value) {
    return hasOnlyKeys(value, new Set([
        'latestVersion',
        'sessionToken',
        'protocolVersion',
        'policySchemaVersion',
        'sessionMode',
        'capabilities'
    ]))
        && typeof value.latestVersion === 'string'
        && value.latestVersion.length >= 1
        && value.latestVersion.length <= 64
        && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(value.latestVersion)
        && typeof value.sessionToken === 'string'
        && /^[a-f0-9]{64}$/.test(value.sessionToken)
        && value.protocolVersion === AUTH_PROTOCOL_VERSION
        && value.policySchemaVersion === POLICY_SCHEMA_VERSION
        && (value.sessionMode === 'full' || value.sessionMode === 'update_only')
        && Array.isArray(value.capabilities)
        && value.capabilities.length === AUTH_CAPABILITIES.length
        && AUTH_CAPABILITIES.every((capability, index) => value.capabilities[index] === capability);
}

function validAuthChallengeResponse(value) {
    return hasOnlyKeys(value, new Set([
        'challenge',
        'expiresInSeconds',
        'protocolVersion',
        'policySchemaVersion'
    ]))
        && typeof value.challenge === 'string'
        && /^[a-f0-9]{64}$/.test(value.challenge)
        && Number.isSafeInteger(value.expiresInSeconds)
        && value.expiresInSeconds >= 5
        && value.expiresInSeconds <= 60
        && value.protocolVersion === AUTH_PROTOCOL_VERSION
        && value.policySchemaVersion === POLICY_SCHEMA_VERSION;
}

function validConnectedMessage(value) {
    return hasOnlyKeys(value, new Set([
        'type',
        'serverName',
        'protocolVersion',
        'policySchemaVersion',
        'sessionMode',
        'policyRevision',
        'configuration',
        'runtimeSettings',
        'gameplayProofEnabled',
        'legacyDetectionPolicy',
    ]))
        && value.type === 'connected'
        && typeof value.serverName === 'string'
        && value.serverName.length >= 1
        && value.serverName.length <= 100
        && value.protocolVersion === AUTH_PROTOCOL_VERSION
        && value.policySchemaVersion === POLICY_SCHEMA_VERSION
        && (value.sessionMode === 'full' || value.sessionMode === 'update_only')
        && validPolicySnapshot(value);
}

function canonicalBase64Bytes(value, maxBytes, allowEmpty = false) {
    if (typeof value !== 'string'
        || (!allowEmpty && value.length === 0)
        || value.length % 4 !== 0
        || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
        return null;
    }
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length > maxBytes || decoded.toString('base64') !== value) return null;
    return decoded;
}

function validUpdateBundle(bundle) {
    if (!hasOnlyKeys(bundle, new Set(['version', 'files', 'signature']))
        || typeof bundle.version !== 'string'
        || bundle.version.length < 1
        || bundle.version.length > 64
        || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(bundle.version)
        || !Array.isArray(bundle.files)
        || bundle.files.length < 1
        || bundle.files.length > MAX_UPDATE_BUNDLE_FILES
        || !canonicalBase64Bytes(bundle.signature, 64)
        || canonicalBase64Bytes(bundle.signature, 64).length !== 64) {
        return false;
    }
    const paths = new Set();
    let encodedBytes = 0;
    for (const file of bundle.files) {
        if (!hasOnlyKeys(file, new Set(['path', 'contentBase64']))
            || typeof file.path !== 'string'
            || file.path.length < 1
            || Buffer.byteLength(file.path, 'utf8') > 200
            || file.path.startsWith('/')
            || file.path.includes('\\')
            || file.path.includes('\0')
            || file.path.split('/').some((segment) => !segment || segment === '.' || segment === '..')
            || paths.has(file.path)
            || typeof file.contentBase64 !== 'string') {
            return false;
        }
        paths.add(file.path);
        encodedBytes += Buffer.byteLength(file.contentBase64, 'utf8');
        if (encodedBytes > MAX_UPDATE_BUNDLE_BASE64_BYTES
            || !canonicalBase64Bytes(file.contentBase64, MAX_UPDATE_BUNDLE_BASE64_BYTES, true)) {
            return false;
        }
    }
    return true;
}

function validGetUpdateAck(value) {
    if (!isPlainObject(value) || typeof value.upToDate !== 'boolean') return false;
    if (value.upToDate) {
        return hasOnlyKeys(value, new Set(['upToDate']));
    }
    return hasOnlyKeys(value, new Set(['upToDate', 'bundle']))
        && validUpdateBundle(value.bundle);
}

function validEvidenceUploadAck(value) {
    return isPlainObject(value)
        && hasOnlyKeys(value, new Set(['evidenceUrl', 'evidenceHash']))
        && typeof value.evidenceUrl === 'string'
        && value.evidenceUrl.length >= 1
        && value.evidenceUrl.length <= 2048
        && /^https?:\/\/[^\s]+$/.test(value.evidenceUrl)
        && typeof value.evidenceHash === 'string'
        && /^[a-f0-9]{64}$/.test(value.evidenceHash);
}

function websocketMessageText(data) {
    let bytes;
    let text;
    if (typeof data === 'string') {
        bytes = Buffer.byteLength(data, 'utf8');
        text = data;
    } else if (Buffer.isBuffer(data)) {
        bytes = data.length;
        text = data.toString('utf8');
    } else if (data instanceof ArrayBuffer) {
        bytes = data.byteLength;
        text = Buffer.from(data).toString('utf8');
    } else if (ArrayBuffer.isView(data)) {
        bytes = data.byteLength;
        text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
    } else {
        return null;
    }
    return bytes <= MAX_INGRESS_WS_MESSAGE_BYTES ? text : null;
}

// CFX exports are process-local but callable by every server resource. Wails' ingress exports are
// private implementation details and include transport/session secrets, so every invocation must
// originate from this resource. The same per-boot capability authenticates JS->Lua local events;
// an unrelated resource can guess an event name but cannot manufacture this value.
const registerCfxExport = exports;
const currentResourceName = typeof global.GetCurrentResourceName === 'function'
    ? global.GetCurrentResourceName()
    : null;
const internalEventCapability = nodeCrypto.randomBytes(32).toString('hex');

function isSameResourceInvocation() {
    if (!currentResourceName || typeof global.GetInvokingResource !== 'function') return false;
    return global.GetInvokingResource() === currentResourceName;
}

function registerPrivateExport(name, handler) {
    registerCfxExport(name, (...args) => {
        if (!isSameResourceInvocation()) {
            log('blocked cross-resource export invocation:', name);
            return null;
        }
        return handler(...args);
    });
}

// =============================================================================
// Logging — console.log, NOT print. FXServer's server-side Node exposes a global `print`, but
// calling it here hard-crashed the Node host (SIGSEGV) on the first log() during connect();
// console.log is the safe, correct sink. This is transport-layer detail, so it's gated behind
// DEV_MODE: in the shipping consumer view (DEV_MODE=false) ingress.js is silent and server.lua
// prints the clean operator status. server.lua pushes its DEV flag here at boot via
// wailsSetLogMode, so the whole resource has a single logging switch.
// =============================================================================
let DEV_MODE = false;

function log(...args) {
    if (DEV_MODE) console.log('[Wails/ingress.js]', ...args);
}

registerPrivateExport('wailsSetLogMode', (dev) => { DEV_MODE = !!dev; });
registerPrivateExport('wailsInternalCapability', () => internalEventCapability);
registerPrivateExport('wailsCreateBanId', () => nodeCrypto.randomUUID());

let runtimeFatalLatched = false;
function latchNodeRuntimeFault(kind, err) {
    if (runtimeFatalLatched) return;
    runtimeFatalLatched = true;
    log(kind + ':', err && err.stack || err);
    console.error('[Wails] Ingress runtime fault; protection gate closed.');
    if (activeConnectAttempt) abortConnectAttempt(activeConnectAttempt, 'node_runtime_fault');
    else if (socket) abortSocketIfCurrent(socket, 'node_runtime_fault');
    rejectAllPending('node_runtime_fault');
    try {
        TriggerEvent('wails:internal:fatal', internalEventCapability, 'node_runtime_fault');
    } catch (_) {}
}
process.on('unhandledRejection', (err) => latchNodeRuntimeFault('UNHANDLED REJECTION', err));
process.on('uncaughtException', (err) => latchNodeRuntimeFault('UNCAUGHT EXCEPTION', err));

// =============================================================================
// Debug/analysis-tool detection (server-side anti-tamper, ported from the pre-rewrite project's
// auth.js). Threat model: whoever has direct access to this FXServer box running an HTTPS-MITM
// proxy (Fiddler, HTTPDebuggerUI) or packet sniffer (Wireshark) to inspect/replay the license
// auth handshake between this resource and the Panel - TLS doesn't protect against that when the
// attacker controls the client machine itself. This is a plain synchronous export (no Promise) -
// server.lua's synchronous return-value handling for this is reliable the same way
// wailsIsConnected's plain boolean return already is; only Promise-returning exports awaited
// across multiple ticks are the documented unreliable case (see Wails/CLAUDE.md).
//
// require('child_process') needs `add_unsafe_child_process_permission "Wails"` in server.cfg.
// server.lua checks the synchronous capability export below before auth and keeps the protection
// gate closed when the permission is missing; silently skipping this scan is not allowed.
// =============================================================================
let _childProcess = null;
let _execSync = null;
let _execFileSync = null;
let _workerThreads = null;
try {
    _childProcess = require('node:child_process');
    _execSync = _childProcess.execSync;
    _execFileSync = _childProcess.execFileSync;
} catch (e) {}
try {
    _workerThreads = require('node:worker_threads');
} catch (e) {}

registerPrivateExport('wailsHasUnsafeChildProcessPermission', () => {
    if (typeof _execSync !== 'function') return false;
    try {
        // Match the proven old Wails check: requiring the module alone is not enough; spawning a
        // harmless command proves that FXServer granted the actual child-process capability.
        _execSync('echo wails', { windowsHide: true, timeout: 1000 });
        return true;
    } catch (e) {
        return false;
    }
});

// Cfx grants child processes and worker threads independently. Requiring worker_threads only
// proves that the built-in module exists; the sandbox permission is enforced when Worker is
// actually constructed. Use a bounded shared-memory handshake so this synchronous capability
// export does not report success before the probe worker has really executed.
const WORKER_PERMISSION_PROBE_TIMEOUT_MS = 2000;
const WORKER_PERMISSION_PROBE_SOURCE = `
    const { workerData } = require('node:worker_threads');
    const state = new Int32Array(workerData);
    Atomics.store(state, 0, 1);
    Atomics.notify(state, 0, 1);
`;
registerPrivateExport('wailsHasUnsafeWorkerPermission', () => {
    if (!_workerThreads || typeof _workerThreads.Worker !== 'function'
        || typeof SharedArrayBuffer !== 'function'
        || typeof Atomics !== 'object'
        || typeof Atomics.wait !== 'function') {
        return false;
    }
    let probe = null;
    try {
        const state = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
        probe = new _workerThreads.Worker(WORKER_PERMISSION_PROBE_SOURCE, {
            eval: true,
            execArgv: [],
            workerData: state.buffer,
        });
        // Consume an asynchronous worker bootstrap error as a failed probe instead of letting it
        // reach the process-level fatal latch after this synchronous export returns.
        probe.on('error', () => {});
        Atomics.wait(state, 0, 0, WORKER_PERMISSION_PROBE_TIMEOUT_MS);
        return Atomics.load(state, 0) === 1;
    } catch (_) {
        return false;
    } finally {
        if (probe) {
            try { void probe.terminate(); } catch (_) {}
        }
    }
});

// When an existing installation predates Cfx's separate worker permission, bootstrap cannot run
// the isolated installer yet. The already-required child-process permission may repair exactly one
// bounded server configuration: a small, non-symlinked .cfg in the Wails resource's ancestor
// directories which already contains Wails' child permission. Zero or multiple matches fail closed.
// The helper keeps a sibling backup and never searches the whole machine.
const WINDOWS_WORKER_PERMISSION_REPAIR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Complete([string]$value) { [Console]::Out.Write($value); exit 0 }
try {
    $resourcePath = $env:WAILS_RESOURCE_PATH
    if ([string]::IsNullOrWhiteSpace($resourcePath) -or $resourcePath.IndexOf([char]0) -ge 0) {
        Complete 'worker_permission_cfg_unsafe'
    }
    $resourcePath = [IO.Path]::GetFullPath($resourcePath)
    if (-not [IO.Path]::IsPathRooted($resourcePath) -or -not (Test-Path -LiteralPath $resourcePath -PathType Container)) {
        Complete 'worker_permission_cfg_unsafe'
    }

    $directories = @()
    $current = Get-Item -LiteralPath $resourcePath -Force
    for ($depth = 0; $depth -lt 7 -and $null -ne $current; $depth += 1) {
        if ($current.PSIsContainer) {
            $directories += $current.FullName
            foreach ($common in @('cfg', 'config')) {
                $commonPath = Join-Path $current.FullName $common
                if (Test-Path -LiteralPath $commonPath -PathType Container) { $directories += $commonPath }
            }
        }
        $parent = [IO.Directory]::GetParent($current.FullName)
        $current = if ($null -eq $parent) { $null } else { Get-Item -LiteralPath $parent.FullName -Force }
    }
    $directories = @($directories | Sort-Object -Unique)

    $childPattern = [regex]::new(
        '^[ \t]*add_unsafe_child_process_permission[ \t]+(?:"Wails"|Wails)[ \t]*(?:#.*)?(?=\r?$)',
        [Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [Text.RegularExpressions.RegexOptions]::Multiline -bor [Text.RegularExpressions.RegexOptions]::CultureInvariant
    )
    $workerPattern = [regex]::new(
        '^[ \t]*add_unsafe_worker_permission[ \t]+(?:"Wails"|Wails)[ \t]*(?:#.*)?\r?\n?',
        [Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [Text.RegularExpressions.RegexOptions]::Multiline -bor [Text.RegularExpressions.RegexOptions]::CultureInvariant
    )
    $matches = @()
    foreach ($directory in $directories) {
        foreach ($file in @(Get-ChildItem -LiteralPath $directory -File -Filter '*.cfg' -Force -ErrorAction SilentlyContinue)) {
            if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $file.Length -gt 1048576) { continue }
            $text = [IO.File]::ReadAllText($file.FullName)
            if ($text.IndexOf([char]0) -ge 0) { continue }
            if ($childPattern.IsMatch($text)) { $matches += $file.FullName }
        }
    }
    $matches = @($matches | Sort-Object -Unique)
    if ($matches.Count -eq 0) { Complete 'worker_permission_cfg_not_found' }
    if ($matches.Count -ne 1) { Complete 'worker_permission_cfg_ambiguous' }

    $target = [IO.Path]::GetFullPath($matches[0])
    $original = [IO.File]::ReadAllText($target)
    if ($childPattern.Matches($original).Count -ne 1) { Complete 'worker_permission_child_ambiguous' }
    $crlf = ([string][char]13) + ([string][char]10)
    $newline = if ($original.Contains($crlf)) { $crlf } else { [string][char]10 }
    $withoutWorker = $workerPattern.Replace($original, '')
    $replacement = '$0' + $newline + 'add_unsafe_worker_permission "Wails"'
    $updated = $childPattern.Replace($withoutWorker, $replacement, 1)
    if ($updated -eq $original) { Complete 'worker_permission_present_in_cfg' }

    $temporary = Join-Path ([IO.Path]::GetDirectoryName($target)) ('.' + [IO.Path]::GetFileName($target) + '.wails-worker-permission.tmp')
    $backup = $target + '.wails-before-worker-permission.bak'
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    [IO.File]::WriteAllText($temporary, $updated, [Text.UTF8Encoding]::new($false))
    try {
        [IO.File]::Replace($temporary, $target, $backup, $true)
    } catch {
        Copy-Item -LiteralPath $target -Destination $backup -Force
        Move-Item -LiteralPath $temporary -Destination $target -Force
    }
    $verified = [IO.File]::ReadAllText($target)
    $orderedPattern = [regex]::new(
        '^[ \t]*add_unsafe_child_process_permission[ \t]+(?:"Wails"|Wails)[ \t]*(?:#.*)?\r?\n[ \t]*add_unsafe_worker_permission[ \t]+"Wails"[ \t]*(?=\r?$)',
        [Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [Text.RegularExpressions.RegexOptions]::Multiline -bor [Text.RegularExpressions.RegexOptions]::CultureInvariant
    )
    if (-not $orderedPattern.IsMatch($verified)) { Complete 'worker_permission_write_failed' }
    Complete 'worker_permission_added'
} catch {
    Complete 'worker_permission_repair_failed'
}
`;

const POSIX_WORKER_PERMISSION_REPAIR_SCRIPT = String.raw`
complete() { printf '%s' "$1"; exit 0; }
resource_path=$WAILS_RESOURCE_PATH
case "$resource_path" in /*) ;; *) complete worker_permission_cfg_unsafe ;; esac
[ -d "$resource_path" ] || complete worker_permission_cfg_unsafe

child_re='^[[:space:]]*add_unsafe_child_process_permission[[:space:]]+("?Wails"?)[[:space:]]*(#.*)?$'
worker_re='^[[:space:]]*add_unsafe_worker_permission[[:space:]]+("?Wails"?)[[:space:]]*(#.*)?$'
target=''
current=$resource_path
depth=0
while [ "$depth" -lt 7 ]; do
    for directory in "$current" "$current/cfg" "$current/config"; do
        [ -d "$directory" ] || continue
        for candidate in "$directory"/*.cfg; do
            [ -f "$candidate" ] || continue
            [ -L "$candidate" ] && continue
            size=$(wc -c < "$candidate" 2>/dev/null) || continue
            [ "$size" -le 1048576 ] 2>/dev/null || continue
            if LC_ALL=C grep -Eiq "$child_re" "$candidate" 2>/dev/null; then
                if [ -n "$target" ] && [ "$target" != "$candidate" ]; then
                    complete worker_permission_cfg_ambiguous
                fi
                target=$candidate
            fi
        done
    done
    parent=$(dirname "$current") || complete worker_permission_cfg_unsafe
    [ "$parent" = "$current" ] && break
    current=$parent
    depth=$((depth + 1))
done
[ -n "$target" ] || complete worker_permission_cfg_not_found

child_count=$(LC_ALL=C grep -Eic "$child_re" "$target" 2>/dev/null) || child_count=0
[ "$child_count" -eq 1 ] || complete worker_permission_child_ambiguous
temporary="$target.wails-worker-permission.tmp.$$"
backup="$target.wails-before-worker-permission.bak"
umask 077
LC_ALL=C awk '
{
    normalized = tolower($0)
    sub(/\r$/, "", normalized)
    if (normalized ~ /^[ \t]*add_unsafe_worker_permission[ \t]+("?wails"?)[ \t]*(#.*)?$/) next
    print $0
    if (normalized ~ /^[ \t]*add_unsafe_child_process_permission[ \t]+("?wails"?)[ \t]*(#.*)?$/) {
        suffix = ($0 ~ /\r$/) ? "\r" : ""
        print "add_unsafe_worker_permission \"Wails\"" suffix
        inserted += 1
    }
}
END { if (inserted != 1) exit 42 }
' "$target" > "$temporary" || { rm -f "$temporary"; complete worker_permission_write_failed; }
if cmp -s "$temporary" "$target"; then
    rm -f "$temporary"
    complete worker_permission_present_in_cfg
fi
cp -p "$target" "$backup" 2>/dev/null || { rm -f "$temporary"; complete worker_permission_write_failed; }
mv "$temporary" "$target" 2>/dev/null || { rm -f "$temporary"; complete worker_permission_write_failed; }
complete worker_permission_added
`;

const WORKER_PERMISSION_REPAIR_RESULTS = new Set([
    'worker_permission_added',
    'worker_permission_present_in_cfg',
    'worker_permission_cfg_not_found',
    'worker_permission_cfg_ambiguous',
    'worker_permission_child_ambiguous',
    'worker_permission_cfg_unsafe',
    'worker_permission_write_failed',
    'worker_permission_repair_failed',
    'worker_permission_platform_unsupported',
    'worker_permission_child_unavailable',
]);

registerPrivateExport('wailsEnsureUnsafeWorkerPermissionConfig', () => {
    if (typeof _execFileSync !== 'function') return 'worker_permission_child_unavailable';
    if (typeof global.GetCurrentResourceName !== 'function'
        || global.GetCurrentResourceName() !== 'Wails'
        || typeof global.GetResourcePath !== 'function') {
        return 'worker_permission_cfg_unsafe';
    }
    const resourcePath = global.GetResourcePath('Wails');
    if (typeof resourcePath !== 'string' || resourcePath.length < 1 || resourcePath.length > 2048
        || /[\0\r\n]/.test(resourcePath) || !nodePath.isAbsolute(resourcePath)) {
        return 'worker_permission_cfg_unsafe';
    }
    const options = {
        cwd: resourcePath,
        encoding: 'utf8',
        env: { ...process.env, WAILS_RESOURCE_PATH: resourcePath },
        maxBuffer: 4096,
        timeout: 8000,
        windowsHide: true,
    };
    let output;
    try {
        if (process.platform === 'win32') {
            output = _execFileSync('powershell.exe', [
                '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                '-Command', WINDOWS_WORKER_PERMISSION_REPAIR_SCRIPT,
            ], options);
        } else if (process.platform === 'linux') {
            output = _execFileSync('/bin/sh', ['-s'], {
                ...options,
                input: POSIX_WORKER_PERMISSION_REPAIR_SCRIPT,
            });
        } else {
            return 'worker_permission_platform_unsupported';
        }
    } catch (_) {
        return 'worker_permission_repair_failed';
    }
    const result = typeof output === 'string' ? output.trim() : '';
    return WORKER_PERMISSION_REPAIR_RESULTS.has(result)
        ? result
        : 'worker_permission_repair_failed';
});

const SHARED_INSTALLER_MAX_INPUT_BYTES = 4 * 1024 * 1024;
const SHARED_INSTALLER_MAX_OUTPUT_BYTES = 256 * 1024;
const SHARED_INSTALLER_TIMEOUT_MS = 30000;
const SHARED_INSTALLER_RESTART_DELAY_MS = 5000;
const TRUSTED_EMBEDDED_OXMYSQL_SHA256 = new Set([
    'd2c43b0b7d0d4778d2b24a9b81f2892bdca2a598aa83aaeca77258e97e6492e6',
]);
let sharedInstallerInFlight = false;
let sharedInstallerRestartScheduled = false;

function normalizeTrustedMysqlScriptReference(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 1024) return null;
    const normalized = value.replaceAll('\\', '/').replace(/^\.\//, '');
    if (normalized.startsWith('@') || normalized.startsWith('/') || normalized.includes('\0')
        || normalized.includes('*') || normalized.split('/').includes('..')
        || /^[A-Za-z]:/.test(normalized) || !/\.(?:js|mjs|cjs)$/i.test(normalized)) {
        return null;
    }
    return normalized;
}

function trustedMysqlProviderMetadataReference(resource) {
    for (const metadataKey of ['shared_script', 'server_script']) {
        const count = Number(global.GetNumResourceMetadata(resource, metadataKey));
        if (!Number.isSafeInteger(count) || count < 0 || count > 1024) return null;
        for (let index = 0; index < count; index += 1) {
            const value = global.GetResourceMetadata(resource, metadataKey, index);
            if (typeof value !== 'string') continue;
            const lower = value.replaceAll('\\', '/').toLowerCase();
            if (metadataKey === 'shared_script') {
                if (lower === '@wails/stuff/shared/shared.js'
                    || lower === '@wails/stuff/shared/shared.lua') continue;
                if (/\.(?:js|mjs|cjs)$/i.test(lower) || lower.includes('*')) return null;
                continue;
            }
            const normalized = normalizeTrustedMysqlScriptReference(value);
            if (normalized) return normalized;
            if (/\.(?:js|mjs|cjs)$/i.test(lower) || lower.includes('*')) return null;
        }
    }
    return null;
}

function isTrustedMysqlProviderResource(resource, trustedHashes = TRUSTED_EMBEDDED_OXMYSQL_SHA256) {
    if (typeof resource !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(resource)
        || resource === currentResourceName
        || typeof global.GetResourcePath !== 'function'
        || typeof global.GetNumResourceMetadata !== 'function'
        || typeof global.GetResourceMetadata !== 'function') {
        return false;
    }
    try {
        const resourcePath = global.GetResourcePath(resource);
        if (typeof resourcePath !== 'string' || resourcePath.length < 1 || resourcePath.length > 2048) return false;
        const providerReference = trustedMysqlProviderMetadataReference(resource);
        if (!providerReference) return false;
        const trustedRoot = nodeFs.realpathSync(resourcePath);
        const candidate = nodePath.resolve(trustedRoot, providerReference);
        const relative = nodePath.relative(trustedRoot, candidate);
        if (!relative || relative.startsWith('..') || nodePath.isAbsolute(relative)) return false;
        const stat = nodeFs.lstatSync(candidate);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > 2 * 1024 * 1024) return false;
        const realCandidate = nodeFs.realpathSync(candidate);
        const realRelative = nodePath.relative(trustedRoot, realCandidate);
        if (!realRelative || realRelative.startsWith('..') || nodePath.isAbsolute(realRelative)) return false;
        const bytes = nodeFs.readFileSync(realCandidate);
        if (bytes.length !== stat.size) return false;
        const digest = nodeCrypto.createHash('sha256').update(bytes).digest('hex');
        return trustedHashes.has(digest);
    } catch (_) {
        return false;
    }
}

registerPrivateExport('wailsIsTrustedMysqlProvider', (resource) =>
    isTrustedMysqlProviderResource(resource));

// The installer itself runs in a short-lived Node worker. FXServer embeds Node, but its
// `process.execPath` points at the FXServer host binary and customer machines do not necessarily
// have a separate `node` executable in PATH. A Worker keeps the manifest scanner isolated without
// depending on an external runtime. Exiting that worker cannot recycle
// FXServer, so the authenticated Lua parent explicitly calls this same-resource-only export after
// a completely successful manifest update. A non-zero host-process exit is deliberate: txAdmin's
// documented automatic recovery covers a crashed FXServer, while a normal `quit` is a clean stop
// and is not an automatic restart request. Lua only calls this while the txAdmin monitor resource
// is running, so an unmanaged server is never silently left offline.
const trustedProcessExit = typeof process.exit === 'function'
    ? process.exit.bind(process)
    : null;
registerPrivateExport('wailsRestartAfterSharedInstall', () => {
    if (typeof trustedProcessExit !== 'function') return false;
    if (sharedInstallerRestartScheduled) return true;
    sharedInstallerRestartScheduled = true;
    setTimeout(() => trustedProcessExit(1), SHARED_INSTALLER_RESTART_DELAY_MS);
    return true;
});

function collectSharedInstallerInventory(ignoredResources) {
    if (typeof global.GetNumResources !== 'function'
        || typeof global.GetResourceByFindIndex !== 'function'
        || typeof global.GetResourcePath !== 'function'
        || typeof global.GetNumResourceMetadata !== 'function'
        || typeof global.GetResourceMetadata !== 'function') {
        throw new Error('resource_inventory_api_unavailable');
    }
    const total = Number(global.GetNumResources());
    if (!Number.isSafeInteger(total) || total < 0 || total > 2048) {
        throw new Error('invalid_resource_inventory_size');
    }
    const resources = [];
    for (let index = 0; index < total; index += 1) {
        const name = global.GetResourceByFindIndex(index);
        if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(name)) continue;
        const resourcePath = global.GetResourcePath(name);
        if (typeof resourcePath !== 'string' || resourcePath.length < 1 || resourcePath.length > 2048) continue;
        const fxmanifestPath = nodePath.join(resourcePath, 'fxmanifest.lua');
        const legacyManifestPath = nodePath.join(resourcePath, '__resource.lua');
        const manifest = nodeFs.existsSync(fxmanifestPath)
            ? 'fxmanifest.lua'
            : nodeFs.existsSync(legacyManifestPath) ? '__resource.lua' : null;
        if (!manifest) continue;

        let hasLua = false;
        let hasJs = false;
        const scriptMetadata = { client: [], server: [], shared: [] };
        for (const metadataKey of ['client_script', 'server_script', 'shared_script']) {
            const count = Number(global.GetNumResourceMetadata(name, metadataKey));
            if (!Number.isSafeInteger(count) || count < 0 || count > 1024) {
                throw new Error('invalid_resource_metadata_count');
            }
            for (let metadataIndex = 0; metadataIndex < count; metadataIndex += 1) {
                const value = global.GetResourceMetadata(name, metadataKey, metadataIndex);
                if (typeof value !== 'string' || value.length > 1024) continue;
                const normalized = value.toLowerCase();
                if (normalized.includes('.lua') || normalized.endsWith('*')) hasLua = true;
                if (normalized.includes('.js') || normalized.endsWith('*')) hasJs = true;
                const lane = metadataKey === 'client_script'
                    ? 'client'
                    : metadataKey === 'server_script' ? 'server' : 'shared';
                if (scriptMetadata[lane].length < 1024) scriptMetadata[lane].push(value);
            }
        }
        // Custom client loaders keep their bootstrap in shared_script but execute the real Lua
        // files from manifest metadata. Include those exact declared files in the client security
        // inventory so their runtime `@@clientloader: <path>` callsites can be verified normally.
        const clientloaderCount = Number(global.GetNumResourceMetadata(name, 'clientloader'));
        if (!Number.isSafeInteger(clientloaderCount) || clientloaderCount < 0 || clientloaderCount > 1024) {
            throw new Error('invalid_clientloader_metadata_count');
        }
        const clientloaderEntries = [];
        for (let metadataIndex = 0; metadataIndex < clientloaderCount; metadataIndex += 1) {
            const value = global.GetResourceMetadata(name, 'clientloader', metadataIndex);
            if (typeof value !== 'string' || value.length > 1024) continue;
            clientloaderEntries.push(value);
            const normalized = value.toLowerCase();
            // The Paradise-style loader executes only its `.lua` entries in the Cfx client VM;
            // `.js` entries are NUI files and must not cause a shared Cfx JS hook or inventory hit.
            if (!normalized.endsWith('.lua')) continue;
            hasLua = true;
            if (scriptMetadata.client.length < 1024) scriptMetadata.client.push(value);
        }
        const ignoreCount = Number(global.GetNumResourceMetadata(name, 'wails_ignore'));
        let ignore = false;
        if (Number.isSafeInteger(ignoreCount) && ignoreCount > 0 && ignoreCount <= 32) {
            for (let metadataIndex = 0; metadataIndex < ignoreCount; metadataIndex += 1) {
                const value = global.GetResourceMetadata(name, 'wails_ignore', metadataIndex);
                if (value !== false && value !== 'false' && value !== '0' && value !== 'no') ignore = true;
            }
        }
        resources.push({
            name,
            path: resourcePath,
            manifest,
            hasLua,
            hasJs,
            ignore,
            scripts: scriptMetadata,
            clientloader: { entries: clientloaderEntries },
        });
    }
    return { ignoredResources, resources };
}

function validateSharedInstallerResult(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const result = {};
    for (const key of ['installed', 'updated', 'removed', 'unchanged', 'skipped']) {
        if (!Number.isSafeInteger(value[key]) || value[key] < 0 || value[key] > 2048) return null;
        result[key] = value[key];
    }
    if (!Array.isArray(value.errors) || value.errors.length > 64) return null;
    result.errors = [];
    for (const entry of value.errors) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)
            || typeof entry.resource !== 'string' || entry.resource.length < 1 || entry.resource.length > 128
            || typeof entry.error !== 'string' || entry.error.length < 1 || entry.error.length > 160) {
            return null;
        }
        result.errors.push({ resource: entry.resource, error: entry.error });
    }
    if (!value.clientLoader || typeof value.clientLoader !== 'object' || Array.isArray(value.clientLoader)
        || !Array.isArray(value.clientLoader.warnings) || value.clientLoader.warnings.length > 64) {
        return null;
    }
    result.clientLoader = { warnings: [] };
    for (const key of ['installed', 'restored', 'unchanged', 'skipped']) {
        const count = value.clientLoader[key];
        if (!Number.isSafeInteger(count) || count < 0 || count > 2048) return null;
        result.clientLoader[key] = count;
    }
    for (const entry of value.clientLoader.warnings) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)
            || typeof entry.resource !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(entry.resource)
            || entry.reason !== 'existing_clientloader_detected') {
            return null;
        }
        result.clientLoader.warnings.push({ resource: entry.resource, reason: entry.reason });
    }
    if (!value.coverage || typeof value.coverage !== 'object' || Array.isArray(value.coverage)
        || value.coverage.version !== 1
        || typeof value.coverage.fingerprint !== 'string'
        || !/^[0-9a-f]{64}$/.test(value.coverage.fingerprint)
        || !value.coverage.totals || typeof value.coverage.totals !== 'object'
        || !Array.isArray(value.coverage.resources) || value.coverage.resources.length > 256
        || typeof value.coverage.truncated !== 'boolean') {
        return null;
    }
    const totals = {};
    for (const key of ['total', 'instrumented', 'ignored', 'escrow', 'unsupported', 'failed', 'dynamic']) {
        const count = value.coverage.totals[key];
        if (!Number.isSafeInteger(count) || count < 0 || count > 2048) return null;
        totals[key] = count;
    }
    const coverageResources = [];
    for (const entry of value.coverage.resources) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)
            || typeof entry.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(entry.name)
            || !['instrumented', 'ignored', 'escrow', 'unsupported', 'uninstalled', 'failed'].includes(entry.status)
            || typeof entry.lua !== 'boolean' || typeof entry.js !== 'boolean'
            || typeof entry.sourceHash !== 'string' || !/^(?:[0-9a-f]{64}|unavailable)$/.test(entry.sourceHash)
            || !Array.isArray(entry.outgoing) || entry.outgoing.length > 128
            || !Array.isArray(entry.handlers) || entry.handlers.length > 128
            || !Array.isArray(entry.rpcOutgoing) || entry.rpcOutgoing.length > 64
            || !Array.isArray(entry.rpcHandlers) || entry.rpcHandlers.length > 64
            || !Number.isSafeInteger(entry.dynamicOutgoing) || entry.dynamicOutgoing < 0 || entry.dynamicOutgoing > 4096
            || !Number.isSafeInteger(entry.dynamicHandlers) || entry.dynamicHandlers < 0 || entry.dynamicHandlers > 4096
            || typeof entry.truncated !== 'boolean') {
            return null;
        }
        const validateCalls = (calls, maximum) => {
            if (calls.length > maximum) return false;
            return calls.every((call) => call && typeof call === 'object' && !Array.isArray(call)
                && typeof call.name === 'string' && call.name.length >= 1 && call.name.length <= 160
                && !/[\0\r\n]/.test(call.name)
                && (call.runtime === 'lua' || call.runtime === 'js')
                && typeof call.file === 'string' && call.file.length >= 1 && call.file.length <= 512
                && !call.file.includes('..') && !/[\0\r\n]/.test(call.file)
                && Number.isSafeInteger(call.line) && call.line >= 1 && call.line <= 10_000_000);
        };
        if (!validateCalls(entry.outgoing, 128) || !validateCalls(entry.handlers, 128)
            || !validateCalls(entry.rpcOutgoing, 64) || !validateCalls(entry.rpcHandlers, 64)) {
            return null;
        }
        if (entry.mysqlProvider !== undefined && typeof entry.mysqlProvider !== 'boolean') return null;
        coverageResources.push({
            name: entry.name,
            status: entry.status,
            lua: entry.lua,
            js: entry.js,
            sourceHash: entry.sourceHash,
            outgoing: entry.outgoing,
            handlers: entry.handlers,
            rpcOutgoing: entry.rpcOutgoing,
            rpcHandlers: entry.rpcHandlers,
            dynamicOutgoing: entry.dynamicOutgoing,
            dynamicHandlers: entry.dynamicHandlers,
            truncated: entry.truncated,
            mysqlProvider: entry.mysqlProvider === true,
        });
    }
    result.coverage = {
        version: 1,
        fingerprint: value.coverage.fingerprint,
        totals,
        resources: coverageResources,
        truncated: value.coverage.truncated,
    };
    return result;
}

registerPrivateExport('wailsRunSharedInstaller', (mode, ignoredResourcesJson, autoClientLoaderEnabled, requestId) => {
    if (sharedInstallerInFlight) {
        deliverResult(requestId, { ok: false, error: 'shared_installer_busy' });
        return;
    }
    try {
        if (!_workerThreads || typeof _workerThreads.Worker !== 'function') {
            throw new Error('shared_installer_worker_unavailable');
        }
        if (mode !== 'install' && mode !== 'uninstall') throw new Error('invalid_shared_installer_mode');
        if (typeof autoClientLoaderEnabled !== 'boolean') throw new Error('invalid_auto_clientloader_setting');
        if (typeof ignoredResourcesJson !== 'string'
            || Buffer.byteLength(ignoredResourcesJson, 'utf8') > 64 * 1024) {
            throw new Error('invalid_ignored_resources');
        }
        const ignoredResources = JSON.parse(ignoredResourcesJson);
        if (!Array.isArray(ignoredResources) || ignoredResources.length > 256
            || ignoredResources.some((value) => typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(value))) {
            throw new Error('invalid_ignored_resources');
        }
        const inventory = {
            ...collectSharedInstallerInventory(ignoredResources),
            mode,
            autoClientLoader: mode === 'install' && autoClientLoaderEnabled,
        };
        const input = JSON.stringify(inventory);
        if (Buffer.byteLength(input, 'utf8') > SHARED_INSTALLER_MAX_INPUT_BYTES) {
            throw new Error('shared_installer_inventory_too_large');
        }
        const currentResourceName = global.GetCurrentResourceName();
        const currentResourcePath = global.GetResourcePath(currentResourceName);
        const installerPath = nodePath.join(currentResourcePath, 'stuff', 'shared', 'shared.js');
        if (!nodeFs.existsSync(installerPath)) throw new Error('shared_installer_missing');
        sharedInstallerInFlight = true;
        const worker = new _workerThreads.Worker(installerPath, {
            argv: ['--wails-install'],
            execArgv: [],
            stdin: true,
            stdout: true,
            stderr: true,
        });
        let stdout = '';
        let stderr = '';
        let outputBytes = 0;
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            sharedInstallerInFlight = false;
            clearTimeout(timeout);
            deliverResult(requestId, result);
        };
        const timeout = setTimeout(() => {
            try { void worker.terminate(); } catch (_) {}
            finish({ ok: false, error: 'shared_installer_timeout' });
        }, SHARED_INSTALLER_TIMEOUT_MS);
        worker.stdout.setEncoding('utf8');
        worker.stderr.setEncoding('utf8');
        worker.stdout.on('data', (chunk) => {
            outputBytes += Buffer.byteLength(chunk, 'utf8');
            if (outputBytes <= SHARED_INSTALLER_MAX_OUTPUT_BYTES) stdout += chunk;
            else try { void worker.terminate(); } catch (_) {}
        });
        worker.stderr.on('data', (chunk) => {
            if (Buffer.byteLength(stderr, 'utf8') < 4096) stderr += chunk;
        });
        worker.on('error', () => finish({
            ok: false,
            error: 'shared_installer_worker_failed',
        }));
        worker.on('exit', (code) => {
            if (settled) return;
            if (outputBytes > SHARED_INSTALLER_MAX_OUTPUT_BYTES) {
                finish({ ok: false, error: 'shared_installer_output_too_large' });
                return;
            }
            if (code !== 0) {
                const message = stderr.trim().replace(/\s+/g, '_').slice(0, 160);
                finish({ ok: false, error: message || 'shared_installer_failed' });
                return;
            }
            try {
                const result = validateSharedInstallerResult(JSON.parse(stdout));
                if (!result) throw new Error('invalid_result');
                finish({ ok: true, data: result });
            } catch (_) {
                finish({ ok: false, error: 'shared_installer_invalid_result' });
            }
        });
        worker.stdin.on('error', () => {});
        worker.stdin.end(input);
    } catch (error) {
        sharedInstallerInFlight = false;
        deliverResult(requestId, {
            ok: false,
            error: error && typeof error.message === 'string' ? error.message : 'shared_installer_failed',
        });
    }
});

const DEBUG_TOOL_PROCESSES = [
    'wireshark.exe',
    'fiddler.exe',
    'fiddler.webui.exe',
    'httpdebuggerui.exe',
    'httpdebuggersvc.exe',
    'charles.exe',
    'mitmproxy.exe',
];

registerPrivateExport('wailsCheckDebugTools', () => {
    if (process.platform !== 'win32' || !_execSync) return null;
    try {
        const stdout = _execSync('tasklist').toString().toLowerCase();
        for (const proc of DEBUG_TOOL_PROCESSES) {
            if (stdout.includes(proc)) return proc;
        }
    } catch (e) {}
    return null;
});

// checkHooks-equivalent (ported from the pre-rewrite project's auth.js) - detects a monkey-patched
// execSync itself, which would otherwise let something intercept/fake the debug-tool scan above.
// Deliberately NOT the original's exact-string comparison (that hardcoded the ENTIRE whitespace-
// normalized function body, which Node's own internal execSync implementation can legitimately
// differ on release-to-release, a real false-positive risk across Node versions) - instead checks
// for the presence of the specific internal calls genuine execSync always makes. A full
// replacement or wrapper is very unlikely to reproduce all three by coincidence. Returns the
// reason string (not null) on mismatch, matching server.lua's other experimental (log-only until
// confirmed clean) checks - this one funnels into that same gate, not straight to a ban.
registerPrivateExport('wailsCheckExecSyncHook', () => {
    if (!_execSync) return null;
    try {
        const src = _execSync.toString().replace(/\s+/g, ' ').trim();
        const expectedCalls = ['normalizeExecArgs', 'spawnSync', 'checkExecSyncError'];
        for (const name of expectedCalls) {
            if (!src.includes(name)) return 'execSync missing expected internal call: ' + name;
        }
    } catch (e) {}
    return null;
});

// Anti-replay/anti-probing check (ported from the pre-rewrite project's checkifstarted/
// justsomethingshehehe export-call-sequence tricks). server.lua's checkExportCallSequence calls
// this exactly twice, once at boot, and expects exactly these two values back in order - a state
// machine bound to ordinal call count, not to any argument, so anything else invoking this export
// out of band (a companion script probing/replaying it, or Lua code calling it again later) throws
// the count off and the third-or-later call reports itself as the tamper signal directly, since at
// that point the only legitimate caller has already gotten its two expected calls.
let _callSequenceCount = 0;
registerPrivateExport('wailsCheckCallSequence', () => {
    _callSequenceCount += 1;
    if (_callSequenceCount === 1) return 'wails_seq_1';
    if (_callSequenceCount === 2) return 'wails_seq_2';
    return 'called_out_of_sequence (count=' + _callSequenceCount + ')';
});

function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label}_timeout after ${ms}ms`)), ms);
        promise.then(
            (v) => {
                clearTimeout(timer);
                resolve(v);
            },
            (e) => {
                clearTimeout(timer);
                reject(e);
            }
        );
    });
}

function safe(promise) {
    return promise.then(
        (data) => ({ ok: true, ...(data && typeof data === 'object' ? data : { data }) }),
        (err) => ({
            ok: false,
            error: (err && err.message) || String(err),
            ...(err && typeof err.errorCode === 'string' ? { errorCode: err.errorCode } : {}),
            ...(err && typeof err.callerIp === 'string' ? { callerIp: err.callerIp } : {}),
            ...(err
                && Number.isInteger(err.retryAfterMs)
                && err.retryAfterMs >= 250
                && err.retryAfterMs <= AUTH_RATE_LIMIT_MAX_RETRY_MS
                ? { retryAfterMs: err.retryAfterMs }
                : {})
        })
    );
}

function retryAfterMilliseconds(headers) {
    const header = headers && headers['retry-after'];
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw !== 'string' || raw.length < 1 || raw.length > 128) return null;
    const value = raw.trim();
    let milliseconds = null;
    if (/^\d{1,6}(?:\.\d{1,3})?$/.test(value)) {
        milliseconds = Math.ceil(Number(value) * 1000);
    } else {
        const deadline = Date.parse(value);
        if (Number.isFinite(deadline)) milliseconds = deadline - Date.now();
    }
    if (!Number.isFinite(milliseconds)) return null;
    return Math.max(250, Math.min(
        Math.ceil(milliseconds),
        AUTH_RATE_LIMIT_MAX_RETRY_MS
    ));
}

// Capability negotiation deliberately lives in an HTTP response header instead of the strict
// auth/connected JSON schemas. An older resource ignores the header, while a newer resource
// talking to an older ingress sees no header and selects the already-supported legacy chunk
// protocol without first sending an unknown WebSocket message that forces a reconnect.
let cachedEvidenceUploadProtocol = 'legacy';
let cachedEvidenceUploadProtocolPinnedLegacy = false;

function selectCachedEvidenceUploadProtocol(headers) {
    if (cachedEvidenceUploadProtocolPinnedLegacy) return;
    const header = headers && headers[EVIDENCE_UPLOAD_PROTOCOL_HEADER];
    const value = Array.isArray(header) ? null : header;
    cachedEvidenceUploadProtocol = value === EVIDENCE_UPLOAD_PROTOCOL_ONE_SHOT_V1
        ? 'one-shot'
        : 'legacy';
}

const AUTH_ERROR_CODES = new Set([
    'no_license_for_ip',
    'ambiguous_license_for_ip',
    'license_banned',
    'license_expired',
    'rate_limited',
    'service_unavailable',
    'protocol_upgrade_required',
    'policy_schema_upgrade_required',
    'invalid_installation_identity',
    'installation_enrollment_required',
    'installation_identity_mismatch',
    'installation_key_rotation_required',
    'installation_proof_rejected',
    'installation_enrollment_state_changed',
    'auth_challenge_expired',
    'auth_challenge_invalid'
]);

function codedAuthError(code, message, metadata = {}) {
    const error = new Error(message || code);
    error.errorCode = code;
    if (typeof metadata.callerIp === 'string') error.callerIp = metadata.callerIp;
    if (Number.isInteger(metadata.retryAfterMs)) error.retryAfterMs = metadata.retryAfterMs;
    return error;
}

function postAuthJson(pathname, bodyValue) {
    const body = JSON.stringify(bodyValue);
    return new Promise((resolve, reject) => {
        let settled = false;
        const resolveOnce = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        const rejectOnce = (error) => {
            if (settled) return;
            settled = true;
            reject(error);
        };
        const url = new URL(pathname, ingressUrl);
        const transport = url.protocol === 'https:' ? https : http;
        const req = transport.request(
            url,
            {
                method: 'POST',
                headers: {
                    ...ingressHeaders,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body)
                }
            },
            (res) => {
                const chunks = [];
                let responseBytes = 0;
                res.on('data', (chunk) => {
                    if (settled) return;
                    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    responseBytes += buffer.length;
                    if (responseBytes > MAX_AUTH_RESPONSE_BYTES) {
                        rejectOnce(new Error('auth_response_too_large'));
                        res.destroy();
                        return;
                    }
                    chunks.push(buffer);
                });
                res.on('end', () => {
                    if (settled) return;
                    const raw = Buffer.concat(chunks, responseBytes).toString('utf8');
                    // The successful body contains the one-time WebSocket credential. Never put
                    // it in FXServer logs; error details are still surfaced by the rejection below.
                    log('auth: response', res.statusCode);
                    let parsed = null;
                    try {
                        parsed = JSON.parse(raw);
                    } catch (e) {
                        /* leave null */
                    }
                    if (
                        typeof res.statusCode === 'number'
                        && res.statusCode >= 200
                        && res.statusCode < 300
                    ) {
                        resolveOnce({ body: parsed, headers: res.headers });
                    } else {
                        const rateLimited = res.statusCode === 429;
                        const suppliedCode = isPlainObject(parsed) && typeof parsed.error === 'string'
                            ? parsed.error
                            : '';
                        const errorCode = rateLimited
                            ? 'rate_limited'
                            : AUTH_ERROR_CODES.has(suppliedCode)
                                ? suppliedCode
                                : `auth_http_${Number(res.statusCode) || 0}`;
                        const callerIp = isPlainObject(parsed)
                            && typeof parsed.callerIp === 'string'
                            && parsed.callerIp.length <= 64
                            ? parsed.callerIp
                            : undefined;
                        rejectOnce(codedAuthError(errorCode, `auth failed: ${errorCode}`, {
                            callerIp,
                            ...(rateLimited ? {
                                retryAfterMs: retryAfterMilliseconds(res.headers)
                                    || AUTH_RATE_LIMIT_DEFAULT_RETRY_MS
                            } : {})
                        }));
                    }
                });
                res.on('error', rejectOnce);
            }
        );
        req.on('error', (err) => {
            log('auth: request error', err);
            rejectOnce(err);
        });
        req.setTimeout(AUTH_REQUEST_TIMEOUT_MS, () => {
            req.destroy(new Error('auth_request_timeout'));
        });
        req.write(body);
        req.end();
    });
}

let installationIdentity = null;
let installationIdentityStorageRoot = null;

function installationStorageError(message) {
    return codedAuthError('installation_identity_storage_invalid', message);
}

function installationIdentityDescriptor(slot) {
    if (slot !== 'current' && slot !== 'candidate') {
        throw installationStorageError('installation identity slot is invalid');
    }
    return { slot, kvp: INSTALLATION_IDENTITY_KVP[slot] };
}

function installationIdentityDirectory() {
    if (installationIdentityStorageRoot) return installationIdentityStorageRoot;
    if (currentResourceName !== 'Wails' || typeof global.GetResourcePath !== 'function') {
        throw installationStorageError('installation identity resource path is unavailable');
    }
    const resourcePath = global.GetResourcePath(currentResourceName);
    if (typeof resourcePath !== 'string' || resourcePath.length < 1 || resourcePath.length > 2048) {
        throw installationStorageError('installation identity resource path is invalid');
    }
    try {
        const resourceRoot = nodeFs.realpathSync(resourcePath);
        const storageRoot = nodePath.resolve(
            resourceRoot,
            'stuff',
            'server',
            '.installation-identity'
        );
        const relative = nodePath.relative(resourceRoot, storageRoot);
        if (!relative || relative.startsWith('..') || nodePath.isAbsolute(relative)) {
            throw new Error('installation identity path escaped resource root');
        }
        nodeFs.mkdirSync(storageRoot, { recursive: true, mode: 0o700 });
        const stat = nodeFs.lstatSync(storageRoot);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
            throw new Error('installation identity path is not a real directory');
        }
        const realStorageRoot = nodeFs.realpathSync(storageRoot);
        const realRelative = nodePath.relative(resourceRoot, realStorageRoot);
        if (!realRelative || realRelative.startsWith('..') || nodePath.isAbsolute(realRelative)) {
            throw new Error('installation identity directory escaped resource root');
        }
        if (process.platform !== 'win32') {
            nodeFs.chmodSync(realStorageRoot, 0o700);
            if ((nodeFs.statSync(realStorageRoot).mode & 0o077) !== 0) {
                throw new Error('installation identity directory permissions are too broad');
            }
        }
        fsyncDirectory(nodePath.dirname(realStorageRoot));
        fsyncDirectory(realStorageRoot);
        installationIdentityStorageRoot = realStorageRoot;
        return installationIdentityStorageRoot;
    } catch (_) {
        throw installationStorageError('installation identity secure directory could not be prepared');
    }
}

function installationIdentitySharePath(slot, shareId) {
    installationIdentityDescriptor(slot);
    if (typeof shareId !== 'string' || !INSTALLATION_IDENTITY_SHARE_ID_PATTERN.test(shareId)) {
        throw installationStorageError('installation identity share id is invalid');
    }
    const root = installationIdentityDirectory();
    const filePath = nodePath.resolve(root, `${slot}-${shareId}.json`);
    const relative = nodePath.relative(root, filePath);
    if (!relative || relative.startsWith('..') || nodePath.isAbsolute(relative)) {
        throw installationStorageError('installation identity share path is invalid');
    }
    return filePath;
}

function requireInstallationKvp() {
    if (typeof global.SetResourceKvp !== 'function'
        || typeof global.GetResourceKvpString !== 'function') {
        throw installationStorageError('FXServer resource KVP is unavailable');
    }
}

function readInstallationKvp(key) {
    requireInstallationKvp();
    const value = global.GetResourceKvpString(key);
    return value === null || value === undefined || value === '' ? null : value;
}

function writeInstallationKvp(key, value) {
    requireInstallationKvp();
    if (typeof value !== 'string'
        || value.length < 1
        || Buffer.byteLength(value, 'utf8') > INSTALLATION_IDENTITY_MAX_RECORD_BYTES) {
        throw installationStorageError('installation identity KVP payload is invalid');
    }
    global.SetResourceKvp(key, value);
    if (global.GetResourceKvpString(key) !== value) {
        throw installationStorageError('installation identity KVP readback failed');
    }
}

function deleteInstallationKvp(key, overwriteFirst = false) {
    requireInstallationKvp();
    if (overwriteFirst && readInstallationKvp(key) !== null) {
        const overwrite = nodeCrypto.randomBytes(128).toString('base64');
        global.SetResourceKvp(key, overwrite);
        if (global.GetResourceKvpString(key) !== overwrite) {
            throw installationStorageError('legacy installation identity overwrite failed');
        }
    }
    if (typeof global.DeleteResourceKvp === 'function') global.DeleteResourceKvp(key);
    else global.SetResourceKvp(key, '');
    if (readInstallationKvp(key) !== null) {
        throw installationStorageError('installation identity KVP deletion failed');
    }
}

function parseInstallationJson(value, label) {
    if (typeof value !== 'string'
        || value.length < 2
        || Buffer.byteLength(value, 'utf8') > INSTALLATION_IDENTITY_MAX_RECORD_BYTES) {
        throw installationStorageError(`${label} is malformed`);
    }
    try {
        const parsed = JSON.parse(value);
        if (!isPlainObject(parsed)) throw new Error('not an object');
        return parsed;
    } catch (_) {
        throw installationStorageError(`${label} is malformed`);
    }
}

function installationIdentityAad(slot, shareId) {
    return Buffer.from(
        `wails-installation-identity-v2\0${slot}\0${shareId}`,
        'utf8'
    );
}

function deriveInstallationWrappingKey(kvpShare, fileShare, salt, slot, shareId) {
    const inputKeyMaterial = Buffer.concat([kvpShare, fileShare]);
    try {
        return Buffer.from(nodeCrypto.hkdfSync(
            'sha256',
            inputKeyMaterial,
            salt,
            installationIdentityAad(slot, shareId),
            32
        ));
    } finally {
        inputKeyMaterial.fill(0);
    }
}

function sealInstallationPrivateKey(privateKey, slot, shareId) {
    installationIdentityDescriptor(slot);
    if (typeof shareId !== 'string' || !INSTALLATION_IDENTITY_SHARE_ID_PATTERN.test(shareId)) {
        throw installationStorageError('installation identity share id is invalid');
    }
    buildInstallationIdentity(privateKey);
    let privateDer = null;
    let wrappingKey = null;
    const kvpShare = nodeCrypto.randomBytes(32);
    const fileShare = nodeCrypto.randomBytes(32);
    const salt = nodeCrypto.randomBytes(32);
    const iv = nodeCrypto.randomBytes(12);
    try {
        const exportedPrivateDer = privateKey.export({ format: 'der', type: 'pkcs8' });
        privateDer = Buffer.isBuffer(exportedPrivateDer)
            ? exportedPrivateDer
            : Buffer.from(exportedPrivateDer);
        if (privateDer.length < 1 || privateDer.length > INSTALLATION_IDENTITY_MAX_PRIVATE_DER_BYTES) {
            throw installationStorageError('installation private key size is invalid');
        }
        wrappingKey = deriveInstallationWrappingKey(kvpShare, fileShare, salt, slot, shareId);
        const cipher = nodeCrypto.createCipheriv('aes-256-gcm', wrappingKey, iv, {
            authTagLength: 16
        });
        cipher.setAAD(installationIdentityAad(slot, shareId));
        const ciphertext = Buffer.concat([cipher.update(privateDer), cipher.final()]);
        const authTag = cipher.getAuthTag();
        return {
            record: {
                version: INSTALLATION_IDENTITY_STORAGE_VERSION,
                algorithm: 'aes-256-gcm',
                kdf: 'hkdf-sha256',
                slot,
                shareId,
                salt: salt.toString('base64'),
                iv: iv.toString('base64'),
                ciphertext: ciphertext.toString('base64'),
                authTag: authTag.toString('base64'),
                kvpShare: kvpShare.toString('base64')
            },
            fileShare: {
                version: INSTALLATION_IDENTITY_STORAGE_VERSION,
                slot,
                shareId,
                share: fileShare.toString('base64')
            }
        };
    } finally {
        if (privateDer) privateDer.fill(0);
        if (wrappingKey) wrappingKey.fill(0);
        kvpShare.fill(0);
        fileShare.fill(0);
        salt.fill(0);
        iv.fill(0);
    }
}

function exactCanonicalBase64(value, expectedBytes) {
    const decoded = canonicalBase64Bytes(value, expectedBytes);
    return decoded && decoded.length === expectedBytes ? decoded : null;
}

function unsealInstallationPrivateKey(record, fileShareRecord, expectedSlot) {
    if (!hasOnlyKeys(record, new Set([
        'version', 'algorithm', 'kdf', 'slot', 'shareId', 'salt', 'iv', 'ciphertext',
        'authTag', 'kvpShare'
    ]))
        || !hasOnlyKeys(fileShareRecord, new Set(['version', 'slot', 'shareId', 'share']))
        || record.version !== INSTALLATION_IDENTITY_STORAGE_VERSION
        || fileShareRecord.version !== INSTALLATION_IDENTITY_STORAGE_VERSION
        || record.algorithm !== 'aes-256-gcm'
        || record.kdf !== 'hkdf-sha256'
        || record.slot !== expectedSlot
        || fileShareRecord.slot !== expectedSlot
        || typeof record.shareId !== 'string'
        || record.shareId !== fileShareRecord.shareId
        || !INSTALLATION_IDENTITY_SHARE_ID_PATTERN.test(record.shareId)) {
        throw installationStorageError('sealed installation identity metadata is invalid');
    }
    const salt = exactCanonicalBase64(record.salt, 32);
    const iv = exactCanonicalBase64(record.iv, 12);
    const authTag = exactCanonicalBase64(record.authTag, 16);
    const kvpShare = exactCanonicalBase64(record.kvpShare, 32);
    const fileShare = exactCanonicalBase64(fileShareRecord.share, 32);
    const ciphertext = canonicalBase64Bytes(
        record.ciphertext,
        INSTALLATION_IDENTITY_MAX_PRIVATE_DER_BYTES
    );
    if (!salt || !iv || !authTag || !kvpShare || !fileShare
        || !ciphertext || ciphertext.length < 1) {
        for (const value of [salt, iv, authTag, kvpShare, fileShare, ciphertext]) {
            if (value) value.fill(0);
        }
        throw installationStorageError('sealed installation identity payload is invalid');
    }
    let wrappingKey = null;
    let privateDer = null;
    try {
        wrappingKey = deriveInstallationWrappingKey(
            kvpShare,
            fileShare,
            salt,
            expectedSlot,
            record.shareId
        );
        const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', wrappingKey, iv, {
            authTagLength: 16
        });
        decipher.setAAD(installationIdentityAad(expectedSlot, record.shareId));
        decipher.setAuthTag(authTag);
        privateDer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        if (privateDer.length < 1 || privateDer.length > INSTALLATION_IDENTITY_MAX_PRIVATE_DER_BYTES) {
            throw new Error('invalid private key size');
        }
        return nodeCrypto.createPrivateKey({
            key: privateDer,
            format: 'der',
            type: 'pkcs8'
        });
    } catch (_) {
        throw installationStorageError('sealed installation identity could not be authenticated');
    } finally {
        if (wrappingKey) wrappingKey.fill(0);
        if (privateDer) privateDer.fill(0);
        salt.fill(0);
        iv.fill(0);
        authTag.fill(0);
        kvpShare.fill(0);
        fileShare.fill(0);
        ciphertext.fill(0);
    }
}

function readInstallationShare(slot, shareId) {
    const sharePath = installationIdentitySharePath(slot, shareId);
    try {
        const stat = nodeFs.lstatSync(sharePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 2
            || stat.size > INSTALLATION_IDENTITY_MAX_RECORD_BYTES) {
            throw new Error('invalid share file');
        }
        if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
            throw new Error('share file permissions are too broad');
        }
        return parseInstallationJson(
            nodeFs.readFileSync(sharePath, 'utf8'),
            'installation identity file share'
        );
    } catch (error) {
        if (error && error.errorCode === 'installation_identity_storage_invalid') throw error;
        throw installationStorageError('installation identity file share could not be loaded');
    }
}

function parseSealedInstallationRecord(raw, slot) {
    const record = parseInstallationJson(raw, 'sealed installation identity');
    if (record.slot !== slot
        || typeof record.shareId !== 'string'
        || !INSTALLATION_IDENTITY_SHARE_ID_PATTERN.test(record.shareId)) {
        throw installationStorageError('sealed installation identity slot is invalid');
    }
    return record;
}

function loadStoredInstallationIdentity(slot) {
    const descriptor = installationIdentityDescriptor(slot);
    const stored = readInstallationKvp(descriptor.kvp);
    if (stored === null) return null;
    const record = parseSealedInstallationRecord(stored, slot);
    const privateKey = unsealInstallationPrivateKey(
        record,
        readInstallationShare(slot, record.shareId),
        slot
    );
    return buildInstallationIdentity(privateKey);
}

function removeInstallationShare(slot, shareId) {
    if (typeof shareId !== 'string' || !INSTALLATION_IDENTITY_SHARE_ID_PATTERN.test(shareId)) {
        return;
    }
    const sharePath = installationIdentitySharePath(slot, shareId);
    try {
        nodeFs.rmSync(sharePath, { force: true });
        if (nodeFs.existsSync(sharePath)) {
            throw new Error('installation identity share deletion failed');
        }
        fsyncDirectory(nodePath.dirname(sharePath));
    } catch (_) {
        throw installationStorageError('installation identity file share could not be deleted');
    }
}

function persistStoredInstallationIdentity(slot, privateKey, allowInvalidPrevious = false) {
    const descriptor = installationIdentityDescriptor(slot);
    const expected = buildInstallationIdentity(privateKey);
    const previousRaw = readInstallationKvp(descriptor.kvp);
    let previousShareId = null;
    if (previousRaw !== null) {
        try {
            previousShareId = parseSealedInstallationRecord(previousRaw, slot).shareId;
        } catch (error) {
            if (!allowInvalidPrevious) throw error;
        }
    }
    const shareId = nodeCrypto.randomBytes(16).toString('hex');
    const sealed = sealInstallationPrivateKey(privateKey, slot, shareId);
    const sealedRaw = JSON.stringify(sealed.record);
    const sharePath = installationIdentitySharePath(slot, shareId);
    let kvpWriteAttempted = false;
    try {
        if (!writeVerifiedJson(sharePath, sealed.fileShare)) {
            throw installationStorageError('installation identity file share readback failed');
        }
        if (process.platform !== 'win32') {
            nodeFs.chmodSync(sharePath, 0o600);
            if ((nodeFs.statSync(sharePath).mode & 0o077) !== 0) {
                throw installationStorageError('installation identity file permissions are too broad');
            }
        }
        kvpWriteAttempted = true;
        writeInstallationKvp(descriptor.kvp, sealedRaw);
        const loaded = loadStoredInstallationIdentity(slot);
        if (!loaded || loaded.keyId !== expected.keyId || loaded.publicKey !== expected.publicKey) {
            throw installationStorageError('installation identity sealed readback mismatch');
        }
        if (previousShareId && previousShareId !== shareId) {
            removeInstallationShare(slot, previousShareId);
        }
        return loaded;
    } catch (error) {
        let previousPointerRestored = !kvpWriteAttempted;
        if (kvpWriteAttempted) {
            try {
                if (previousRaw !== null) writeInstallationKvp(descriptor.kvp, previousRaw);
                else deleteInstallationKvp(descriptor.kvp);
                previousPointerRestored = readInstallationKvp(descriptor.kvp) === previousRaw;
            } catch (_) {
                // If rollback itself fails, retain the new authenticated share. Deleting it here
                // could leave a successfully-written KVP pointer aimed at missing key material.
                previousPointerRestored = false;
            }
        }
        if (previousPointerRestored) {
            try { removeInstallationShare(slot, shareId); } catch (_) {}
        }
        if (error && error.errorCode === 'installation_identity_storage_invalid') throw error;
        throw installationStorageError('installation identity could not be persisted securely');
    }
}

function deleteStoredInstallationIdentity(slot) {
    const descriptor = installationIdentityDescriptor(slot);
    const raw = readInstallationKvp(descriptor.kvp);
    if (raw === null) return;
    let shareId = null;
    try { shareId = parseSealedInstallationRecord(raw, slot).shareId; } catch (_) {}
    deleteInstallationKvp(descriptor.kvp);
    if (shareId) removeInstallationShare(slot, shareId);
}

function migrateLegacyInstallationIdentity() {
    const stored = readInstallationKvp(LEGACY_INSTALLATION_PRIVATE_KEY_KVP);
    if (stored === null) return null;
    const bytes = canonicalBase64Bytes(stored, INSTALLATION_IDENTITY_MAX_PRIVATE_DER_BYTES);
    if (!bytes || bytes.length < 1) {
        if (bytes) bytes.fill(0);
        throw installationStorageError('stored legacy installation identity is malformed');
    }
    try {
        const privateKey = nodeCrypto.createPrivateKey({
            key: bytes,
            format: 'der',
            type: 'pkcs8'
        });
        const migrated = persistStoredInstallationIdentity('current', privateKey);
        deleteInstallationKvp(LEGACY_INSTALLATION_PRIVATE_KEY_KVP, true);
        return migrated;
    } catch (error) {
        if (error && error.errorCode === 'installation_identity_storage_invalid') throw error;
        throw installationStorageError('stored legacy installation identity could not be migrated');
    } finally {
        bytes.fill(0);
    }
}

function scrubLegacyInstallationIdentity() {
    if (readInstallationKvp(LEGACY_INSTALLATION_PRIVATE_KEY_KVP) !== null) {
        deleteInstallationKvp(LEGACY_INSTALLATION_PRIVATE_KEY_KVP, true);
    }
}

function buildInstallationIdentity(privateKey) {
    const publicKey = nodeCrypto.createPublicKey(privateKey);
    if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519') {
        throw codedAuthError(
            'installation_identity_storage_invalid',
            'installation identity is not Ed25519'
        );
    }
    const publicDer = publicKey.export({ format: 'der', type: 'spki' });
    return Object.freeze({
        privateKey,
        publicKey: publicDer.toString('base64'),
        keyId: nodeCrypto.createHash('sha256').update(publicDer).digest('hex')
    });
}

function getInstallationIdentity(forceRotate = false) {
    if (!forceRotate && installationIdentity) return installationIdentity;
    if (forceRotate) {
        const storedCandidate = loadStoredInstallationIdentity('candidate');
        if (storedCandidate) return storedCandidate;
        const generatedCandidate = nodeCrypto.generateKeyPairSync('ed25519');
        return persistStoredInstallationIdentity('candidate', generatedCandidate.privateKey);
    }
    const storedCurrent = loadStoredInstallationIdentity('current');
    if (storedCurrent) {
        scrubLegacyInstallationIdentity();
        installationIdentity = storedCurrent;
        return installationIdentity;
    }
    const migrated = migrateLegacyInstallationIdentity();
    if (migrated) {
        installationIdentity = migrated;
        return installationIdentity;
    }
    const generated = nodeCrypto.generateKeyPairSync('ed25519');
    installationIdentity = persistStoredInstallationIdentity('current', generated.privateKey);
    return installationIdentity;
}

function hasInstallationIdentityCandidate() {
    return readInstallationKvp(INSTALLATION_IDENTITY_KVP.candidate) !== null;
}

function promoteInstallationIdentityCandidate(candidate) {
    // A backend-authorized recovery may replace a locally damaged current pointer. The previous
    // bytes are still kept until the replacement has passed authenticated readback, so a failed
    // write can restore even a malformed record without silently generating a new authority.
    const promoted = persistStoredInstallationIdentity('current', candidate.privateKey, true);
    deleteStoredInstallationIdentity('candidate');
    installationIdentity = promoted;
    return installationIdentity;
}

function discardInstallationIdentityCandidate() {
    deleteStoredInstallationIdentity('candidate');
}

function canonicalAuthProofBytes(fields) {
    return Buffer.from(JSON.stringify({
        purpose: 'wails-ingress-auth-v4',
        challenge: fields.challenge,
        version: fields.version,
        protocolVersion: fields.protocolVersion,
        policySchemaVersion: fields.policySchemaVersion,
        bootId: fields.bootId,
        keyId: fields.keyId,
        publicKey: fields.publicKey,
        serverName: fields.serverName || ''
    }), 'utf8');
}

async function performInstallationAuth(version, identity) {
    const rawServerName = String(GetConvar('sv_hostname', '') || '').trim().slice(0, 100);
    const common = {
        version,
        protocolVersion: AUTH_PROTOCOL_VERSION,
        policySchemaVersion: POLICY_SCHEMA_VERSION,
        bootId: resourceBootId,
        keyId: identity.keyId,
        publicKey: identity.publicKey,
        ...(rawServerName ? { serverName: rawServerName } : {})
    };

    const challengeResponse = await postAuthJson('/auth/challenge', common);
    if (!validAuthChallengeResponse(challengeResponse.body)) {
        throw codedAuthError('auth_protocol_malformed', 'auth challenge response was malformed');
    }
    const proof = {
        ...common,
        challenge: challengeResponse.body.challenge
    };
    const signature = nodeCrypto.sign(
        null,
        canonicalAuthProofBytes(proof),
        identity.privateKey
    ).toString('base64');
    const authResponse = await postAuthJson('/auth', { ...proof, signature });
    if (!validAuthResponse(authResponse.body)) {
        throw codedAuthError('auth_protocol_malformed', 'auth response was malformed');
    }
    selectCachedEvidenceUploadProtocol(authResponse.headers);
    return authResponse.body;
}

async function authRequest(version) {
    const attemptedSlots = new Set();

    async function attempt(slot) {
        if (attemptedSlots.has(slot)) {
            throw codedAuthError(
                'installation_identity_mismatch',
                'installation identity recovery attempt was already consumed'
            );
        }
        attemptedSlots.add(slot);
        const candidate = slot === 'candidate';
        let identity;
        try {
            identity = getInstallationIdentity(candidate);
        } catch (error) {
            // Do not overwrite an unreadable current identity locally. Stage a separate recovery
            // key instead; the ingress accepts it only while the owner has explicitly opened a
            // rotation window. Without that server-side authorization it remains powerless.
            if (!candidate
                && error
                && error.errorCode === 'installation_identity_storage_invalid'
                && !attemptedSlots.has('candidate')) {
                return attempt('candidate');
            }
            throw error;
        }
        try {
            const response = await performInstallationAuth(version, identity);
            if (candidate) {
                // The backend has committed this public key before issuing the session token.
                // Only now replace the current local key. If this promotion is interrupted, the
                // sealed candidate remains recoverable on the next connection attempt.
                promoteInstallationIdentityCandidate(identity);
            } else if (hasInstallationIdentityCandidate()) {
                // A successful current-key proof means a previously staged candidate was never
                // accepted (for example because its rotation window expired). It cannot be an
                // authority for a later, unrelated rotation and is removed before continuing.
                discardInstallationIdentityCandidate();
            }
            return response;
        } catch (error) {
            const mayStageRotation = !candidate
                && error
                && error.errorCode === 'installation_key_rotation_required'
                && !attemptedSlots.has('candidate');
            const mayRecoverCommittedRotation = !candidate
                && error
                && error.errorCode === 'installation_identity_mismatch'
                && hasInstallationIdentityCandidate()
                && !attemptedSlots.has('candidate');
            if (mayStageRotation || mayRecoverCommittedRotation) {
                return attempt('candidate');
            }
            throw error;
        }
    }

    return attempt('current');
}

function send(type, payload) {
    return new Promise((resolve, reject) => {
        const targetSocket = socket;
        if (!targetSocket || targetSocket.readyState !== 1 /* OPEN */) {
            reject(new Error('not_connected'));
            return;
        }
        const critical = Object.prototype.hasOwnProperty.call(CRITICAL_ACK_TIMEOUT_MS, type);
        const pendingLimit = critical
            ? MAX_PENDING_ACKS
            : MAX_PENDING_ACKS - RESERVED_CRITICAL_ACKS;
        if (pendingById.size >= pendingLimit) {
            reject(new Error('pending_ack_limit_exceeded'));
            // Ordinary sync/WebRTC traffic is capped below the global ceiling so it can never
            // consume the slots reserved for ban/integrity/policy liveness. Only exhaustion of
            // the full critical pool is a control-plane fault worth replacing this socket for.
            if (critical && pendingById.size >= MAX_PENDING_ACKS) {
                abortSocketIfCurrent(targetSocket, 'pending_ack_limit_exceeded');
            }
            return;
        }
        outboundRequestCounter += 1n;
        const requestId = `${outboundRequestPrefix}-${outboundRequestCounter.toString(36)}`;
        let serialized;
        try {
            serialized = JSON.stringify(payload === undefined
                ? { type, requestId }
                : { type, requestId, payload });
        } catch (_) {
            reject(new Error('outbound_message_not_serializable'));
            return;
        }
        const outboundLimit = type === 'reportIntegrity'
            ? MAX_REPORT_INTEGRITY_REQUEST_BYTES
            : type === 'evidenceUpload'
                ? MAX_EVIDENCE_UPLOAD_REQUEST_BYTES
                : MAX_OUTBOUND_REQUEST_BYTES;
        const serializedBytes = Buffer.byteLength(serialized, 'utf8');
        if (serializedBytes > outboundLimit) {
            reject(new Error('outbound_message_too_large'));
            return;
        }
        if (type === 'evidenceUpload') {
            const buffered = Number(targetSocket.bufferedAmount || 0);
            if (!Number.isFinite(buffered)
                || buffered < 0
                || buffered + serializedBytes > MAX_SOCKET_BUFFERED_BYTES) {
                reject(new Error('evidence_upload_backpressured'));
                return;
            }
        }
        const ackTimeoutMs = CRITICAL_ACK_TIMEOUT_MS[type] || 30000;
        const expiresAt = setTimeout(() => {
            const pending = pendingById.get(requestId);
            if (!pending) return;
            pendingById.delete(requestId);
            pending.reject(new Error(`${type}_ack_timeout`));
            if (CRITICAL_ACK_TIMEOUT_MS[type]) {
                abortSocketIfCurrent(targetSocket, `${type}_ack_timeout`);
            }
        }, ackTimeoutMs);
        pendingById.set(requestId, { type, socket: targetSocket, resolve, reject, expiresAt });
        try {
            targetSocket.send(serialized);
        } catch (error) {
            pendingById.delete(requestId);
            clearTimeout(expiresAt);
            reject(error);
            if (CRITICAL_ACK_TIMEOUT_MS[type]) {
                abortSocketIfCurrent(targetSocket, `${type}_send_failed`);
            }
        }
    });
}

// Defense in depth for a mixed rolling deployment: the /auth request may hit a new instance while
// its WebSocket lands on an older instance. Pin the process to legacy only after that exact
// authenticated old-server rejection. An ordinary transport loss must still retry the idempotent
// one-shot request because the remote file may already have been committed before its ACK was lost.
const LEGACY_CACHED_EVIDENCE_CHUNK_BYTES = 2 * 1024;
// Keep multiple old-protocol chunks in flight so a 1 MiB replay pays disk throughput plus roughly
// one network round-trip per window, not one round-trip for every one of its 512 chunks. Twenty-four
// stays far below send()'s 104 non-critical ACK slots and the old ingress image's 520-message /
// 8 MiB evidence queue, leaving ample headroom for control-plane traffic.
const LEGACY_CACHED_EVIDENCE_ACK_WINDOW = 24;

function requireLegacyCachedEvidenceUpload(originSocket) {
    let foundPendingUpload = false;
    for (const pending of pendingById.values()) {
        if (pending.socket === originSocket && pending.type === 'evidenceUpload') {
            foundPendingUpload = true;
            break;
        }
    }
    if (!foundPendingUpload) return false;
    cachedEvidenceUploadProtocol = 'legacy';
    cachedEvidenceUploadProtocolPinnedLegacy = true;
    return true;
}

function validEvidenceCaptureId(value) {
    return typeof value === 'string'
        && value.length >= 5
        && value.length <= 96
        && /^\d+-\d+-\d+$/.test(value);
}

function createEvidenceCaptureId(playerId, timerValue) {
    if (!Number.isInteger(playerId)
        || playerId < 1
        || playerId > 65535
        || !Number.isInteger(timerValue)
        || timerValue < 0
        || timerValue > 4294967295) {
        return null;
    }
    const randomSuffix = nodeCrypto.randomBytes(8).readBigUInt64BE(0).toString(10);
    return `${playerId}-${timerValue}-${randomSuffix}`;
}

function evidenceError(message, errorCode) {
    const error = new Error(message);
    error.errorCode = errorCode;
    return error;
}

function validEvidenceStartPayload(payload) {
    return isPlainObject(payload)
        && hasOnlyKeys(payload, new Set([
            'captureId',
            'playerId',
            'playerName',
            'playerLicense',
            'detectionType',
            'reason',
            'mimeType',
        ]))
        && validEvidenceCaptureId(payload.captureId)
        && Number.isInteger(payload.playerId)
        && payload.playerId >= 1
        && payload.playerId <= 65535
        && typeof payload.playerName === 'string'
        && payload.playerName.length >= 1
        && payload.playerName.length <= 128
        && typeof payload.playerLicense === 'string'
        && payload.playerLicense.length >= 1
        && payload.playerLicense.length <= 256
        && typeof payload.detectionType === 'string'
        && payload.detectionType.length >= 1
        && payload.detectionType.length <= 128
        && typeof payload.reason === 'string'
        && payload.reason.length >= 1
        && payload.reason.length <= 512
        && typeof payload.mimeType === 'string'
        && payload.mimeType.length >= 1
        && payload.mimeType.length <= 64;
}

let localEvidenceSpoolRoot = null;

function fsyncDirectory(directory) {
    // Windows does not allow opening directories through fs.openSync. On POSIX, syncing the file
    // alone is not sufficient: the rename/mkdir directory entry also has to reach stable storage.
    if (process.platform === 'win32') return;
    let fd = null;
    try {
        fd = nodeFs.openSync(directory, 'r');
        nodeFs.fsyncSync(fd);
    } finally {
        if (fd !== null) {
            try { nodeFs.closeSync(fd); } catch (_) {}
        }
    }
}

function evidenceSpoolRoot() {
    if (localEvidenceSpoolRoot) return localEvidenceSpoolRoot;
    if (!currentResourceName || typeof global.GetResourcePath !== 'function') {
        throw evidenceError('evidence_spool_path_unavailable', 'local_evidence_unavailable');
    }
    const resourcePath = global.GetResourcePath(currentResourceName);
    if (typeof resourcePath !== 'string' || resourcePath.length < 1) {
        throw evidenceError('evidence_spool_path_unavailable', 'local_evidence_unavailable');
    }
    localEvidenceSpoolRoot = nodePath.resolve(
        resourcePath,
        'stuff',
        'server',
        '.evidence-spool'
    );
    nodeFs.mkdirSync(localEvidenceSpoolRoot, { recursive: true, mode: 0o700 });
    fsyncDirectory(nodePath.dirname(localEvidenceSpoolRoot));
    fsyncDirectory(localEvidenceSpoolRoot);
    return localEvidenceSpoolRoot;
}

function evidencePaths(captureId) {
    if (!validEvidenceCaptureId(captureId)) {
        throw evidenceError('invalid_evidence_capture_id', 'local_evidence_invalid');
    }
    const root = evidenceSpoolRoot();
    const directory = nodePath.resolve(root, captureId);
    const relative = nodePath.relative(root, directory);
    if (!relative || relative.startsWith('..') || nodePath.isAbsolute(relative)) {
        throw evidenceError('invalid_evidence_capture_path', 'local_evidence_invalid');
    }
    return {
        directory,
        metadata: nodePath.join(directory, 'metadata.json'),
        part: nodePath.join(directory, 'clip.webm.part'),
        clip: nodePath.join(directory, 'clip.webm'),
        manifest: nodePath.join(directory, 'complete.json'),
    };
}

function closeLocalEvidenceCapture(capture) {
    if (!capture || capture.fd === null) return;
    try { nodeFs.closeSync(capture.fd); } catch (_) {}
    capture.fd = null;
}

function removeLocalEvidenceDirectory(paths) {
    try {
        nodeFs.rmSync(paths.directory, { recursive: true, force: true });
        fsyncDirectory(nodePath.dirname(paths.directory));
        return true;
    } catch (_) {
        return false;
    }
}

function abortLocalEvidenceCapture(captureId) {
    if (!validEvidenceCaptureId(captureId)) return false;
    if (localEvidenceUploads.has(captureId)) return false;
    const capture = localEvidenceCaptures.get(captureId);
    if (capture) {
        localEvidenceCaptures.delete(captureId);
        closeLocalEvidenceCapture(capture);
        return removeLocalEvidenceDirectory(capture.paths);
    }
    let paths;
    try {
        paths = evidencePaths(captureId);
    } catch (_) {
        return false;
    }
    // A completed clip may already be referenced by the durable ban spool. Abort is only allowed
    // to remove an unfinished capture; completed evidence is retired explicitly after its remote
    // URL/hash have themselves been persisted.
    if (nodeFs.existsSync(paths.manifest) && nodeFs.existsSync(paths.clip)) return true;
    return removeLocalEvidenceDirectory(paths);
}

function pruneLocalEvidenceCaptures(now = Date.now()) {
    for (const [captureId, capture] of localEvidenceCaptures.entries()) {
        if (now - capture.createdAt < 0
            || now - capture.createdAt > MAX_EVIDENCE_CAPTURE_AGE_MS) {
            localEvidenceCaptures.delete(captureId);
            closeLocalEvidenceCapture(capture);
            removeLocalEvidenceDirectory(capture.paths);
        }
    }
}

function evidenceSpoolUsage(now = Date.now()) {
    const root = evidenceSpoolRoot();
    let entries = 0;
    let bytes = 0;
    for (const entry of nodeFs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !validEvidenceCaptureId(entry.name)) continue;
        const paths = evidencePaths(entry.name);
        if (!localEvidenceCaptures.has(entry.name)) {
            let newestMtime = 0;
            let complete = false;
            try {
                complete = nodeFs.existsSync(paths.manifest) && nodeFs.existsSync(paths.clip);
                const probe = complete ? paths.manifest : paths.directory;
                newestMtime = nodeFs.statSync(probe).mtimeMs;
            } catch (_) {}
            const ttl = complete ? EVIDENCE_ORPHAN_TTL_MS : EVIDENCE_INCOMPLETE_TTL_MS;
            if (newestMtime > 0 && now - newestMtime > ttl) {
                removeLocalEvidenceDirectory(paths);
                continue;
            }
        }
        entries += 1;
        for (const filePath of [paths.part, paths.clip, paths.metadata, paths.manifest]) {
            try { bytes += nodeFs.statSync(filePath).size; } catch (_) {}
        }
    }
    return { entries, bytes };
}

function writeVerifiedJson(filePath, value) {
    const payload = JSON.stringify(value);
    const temporary = `${filePath}.${resourceBootId}.tmp`;
    let fd = null;
    try {
        fd = nodeFs.openSync(temporary, 'wx', 0o600);
        nodeFs.writeFileSync(fd, payload, 'utf8');
        nodeFs.fsyncSync(fd);
        nodeFs.closeSync(fd);
        fd = null;
        nodeFs.renameSync(temporary, filePath);
        fsyncDirectory(nodePath.dirname(filePath));
        return nodeFs.readFileSync(filePath, 'utf8') === payload;
    } finally {
        if (fd !== null) {
            try { nodeFs.closeSync(fd); } catch (_) {}
        }
        try { nodeFs.rmSync(temporary, { force: true }); } catch (_) {}
    }
}

function evidenceStart(payload) {
    pruneLocalEvidenceCaptures();
    if (!validEvidenceStartPayload(payload)
        || localEvidenceCaptures.has(payload.captureId)
        || localEvidenceCaptures.size >= MAX_ACTIVE_EVIDENCE_CAPTURES) {
        return false;
    }
    let paths;
    let capture = null;
    try {
        const usage = evidenceSpoolUsage();
        if (usage.entries >= MAX_EVIDENCE_SPOOL_ENTRIES
            || usage.bytes >= MAX_EVIDENCE_SPOOL_BYTES) {
            return false;
        }
        paths = evidencePaths(payload.captureId);
        if (nodeFs.existsSync(paths.directory)) {
            // Capture ids are generated from source/timer/high-entropy suffix. A collision is not
            // allowed to overwrite either a completed clip or an active/stale record.
            return false;
        }
        nodeFs.mkdirSync(paths.directory, { mode: 0o700 });
        fsyncDirectory(nodePath.dirname(paths.directory));
        const startedAt = new Date().toISOString();
        if (!writeVerifiedJson(paths.metadata, {
            version: 1,
            ...payload,
            startedAt,
        })) {
            throw evidenceError('evidence_metadata_write_failed', 'local_evidence_write_failed');
        }
        const fd = nodeFs.openSync(paths.part, 'wx', 0o600);
        fsyncDirectory(paths.directory);
        capture = {
            captureId: payload.captureId,
            metadata: { ...payload, startedAt },
            paths,
            fd,
            bytes: 0,
            nextChunk: 0,
            createdAt: Date.now(),
        };
        localEvidenceCaptures.set(payload.captureId, capture);
        return true;
    } catch (error) {
        if (capture) closeLocalEvidenceCapture(capture);
        if (paths) removeLocalEvidenceDirectory(paths);
        log('local evidence start failed:', error && error.message || error);
        return false;
    }
}

function decodeEvidenceChunk(value) {
    if (typeof value !== 'string'
        || value.length < 1
        || value.length > 90000
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        return null;
    }
    let chunk;
    try {
        chunk = Buffer.from(value, 'base64');
    } catch (_) {
        return null;
    }
    if (chunk.length < 1
        || chunk.length > MAX_EVIDENCE_CHUNK_BYTES
        || chunk.toString('base64') !== value) {
        return null;
    }
    return chunk;
}

function evidenceChunk(payload) {
    pruneLocalEvidenceCaptures();
    if (!isPlainObject(payload)
        || !hasOnlyKeys(payload, new Set(['captureId', 'chunkIndex', 'chunkBase64']))
        || !validEvidenceCaptureId(payload.captureId)
        || !Number.isInteger(payload.chunkIndex)
        || payload.chunkIndex < 0
        || payload.chunkIndex >= MAX_EVIDENCE_CAPTURE_CHUNKS) {
        return false;
    }
    const capture = localEvidenceCaptures.get(payload.captureId);
    const chunk = decodeEvidenceChunk(payload.chunkBase64);
    if (!capture
        || capture.fd === null
        || capture.nextChunk !== payload.chunkIndex
        || !chunk
        || capture.bytes + chunk.length > MAX_EVIDENCE_CAPTURE_BYTES) {
        return false;
    }
    try {
        const written = nodeFs.writeSync(capture.fd, chunk, 0, chunk.length, null);
        if (written !== chunk.length) throw new Error('short evidence spool write');
        capture.bytes += chunk.length;
        capture.nextChunk += 1;
        return true;
    } catch (error) {
        localEvidenceCaptures.delete(payload.captureId);
        closeLocalEvidenceCapture(capture);
        removeLocalEvidenceDirectory(capture.paths);
        log('local evidence chunk failed:', error && error.message || error);
        return false;
    } finally {
        chunk.fill(0);
    }
}

function evidenceFinalize(payload) {
    pruneLocalEvidenceCaptures();
    if (!isPlainObject(payload)
        || !hasOnlyKeys(payload, new Set(['captureId', 'totalChunks']))
        || !validEvidenceCaptureId(payload.captureId)
        || !Number.isInteger(payload.totalChunks)
        || payload.totalChunks < 1
        || payload.totalChunks > MAX_EVIDENCE_CAPTURE_CHUNKS) {
        return Promise.reject(evidenceError(
            'invalid_evidence_finalize',
            'local_evidence_invalid'
        ));
    }
    const capture = localEvidenceCaptures.get(payload.captureId);
    if (!capture
        || capture.fd === null
        || capture.nextChunk !== payload.totalChunks
        || capture.bytes < 1
        || capture.bytes > MAX_EVIDENCE_CAPTURE_BYTES) {
        return Promise.reject(evidenceError(
            'evidence_capture_not_active',
            'local_evidence_incomplete'
        ));
    }
    try {
        nodeFs.fsyncSync(capture.fd);
        closeLocalEvidenceCapture(capture);
        nodeFs.renameSync(capture.paths.part, capture.paths.clip);
        fsyncDirectory(capture.paths.directory);
        const clip = nodeFs.readFileSync(capture.paths.clip);
        const clipSha256 = nodeCrypto.createHash('sha256').update(clip).digest('hex');
        const evidenceHash = nodeCrypto.createHash('sha256')
            .update('wails-evidence-v1\0')
            .update(clip)
            .digest('hex');
        clip.fill(0);
        const manifest = {
            version: 1,
            complete: true,
            ...capture.metadata,
            completedAt: new Date().toISOString(),
            videoBytes: capture.bytes,
            totalChunks: capture.nextChunk,
            clipSha256,
            evidenceHash,
        };
        if (!writeVerifiedJson(capture.paths.manifest, manifest)) {
            throw evidenceError(
                'evidence_manifest_write_failed',
                'local_evidence_write_failed'
            );
        }
        localEvidenceCaptures.delete(payload.captureId);
        return Promise.resolve({
            data: {
                captureId: payload.captureId,
                cached: true,
                videoBytes: capture.bytes,
                evidenceHash,
            },
        });
    } catch (error) {
        localEvidenceCaptures.delete(payload.captureId);
        closeLocalEvidenceCapture(capture);
        removeLocalEvidenceDirectory(capture.paths);
        return Promise.reject(error);
    }
}

function validLocalEvidenceManifest(value, captureId) {
    return isPlainObject(value)
        && value.version === 1
        && value.complete === true
        && value.captureId === captureId
        && validEvidenceStartPayload({
            captureId: value.captureId,
            playerId: value.playerId,
            playerName: value.playerName,
            playerLicense: value.playerLicense,
            detectionType: value.detectionType,
            reason: value.reason,
            mimeType: value.mimeType,
        })
        && typeof value.startedAt === 'string'
        && value.startedAt.length >= 20
        && value.startedAt.length <= 64
        && Number.isInteger(value.videoBytes)
        && value.videoBytes >= 1
        && value.videoBytes <= MAX_EVIDENCE_CAPTURE_BYTES
        && Number.isInteger(value.totalChunks)
        && value.totalChunks >= 1
        && value.totalChunks <= MAX_EVIDENCE_CAPTURE_CHUNKS
        && typeof value.clipSha256 === 'string'
        && /^[a-f0-9]{64}$/.test(value.clipSha256)
        && typeof value.evidenceHash === 'string'
        && /^[a-f0-9]{64}$/.test(value.evidenceHash);
}

async function uploadCachedEvidenceLegacy(manifest, clip) {
    await send('evidenceStart', {
        captureId: manifest.captureId,
        playerId: manifest.playerId,
        playerName: manifest.playerName,
        playerLicense: manifest.playerLicense,
        detectionType: manifest.detectionType,
        reason: manifest.reason,
        mimeType: manifest.mimeType,
    });
    const totalChunks = Math.ceil(clip.length / LEGACY_CACHED_EVIDENCE_CHUNK_BYTES);
    if (totalChunks < 1 || totalChunks > 512) {
        throw evidenceError('local_evidence_invalid', 'local_evidence_invalid');
    }
    for (
        let windowStart = 0;
        windowStart < totalChunks;
        windowStart += LEGACY_CACHED_EVIDENCE_ACK_WINDOW
    ) {
        const windowEnd = Math.min(
            windowStart + LEGACY_CACHED_EVIDENCE_ACK_WINDOW,
            totalChunks
        );
        const acknowledgements = [];
        for (let chunkIndex = windowStart; chunkIndex < windowEnd; chunkIndex += 1) {
            const start = chunkIndex * LEGACY_CACHED_EVIDENCE_CHUNK_BYTES;
            const end = Math.min(start + LEGACY_CACHED_EVIDENCE_CHUNK_BYTES, clip.length);
            acknowledgements.push(send('evidenceChunk', {
                captureId: manifest.captureId,
                chunkIndex,
                chunkBase64: clip.subarray(start, end).toString('base64'),
            }));
        }
        await Promise.all(acknowledgements);
    }
    return send('evidenceFinalize', {
        captureId: manifest.captureId,
        totalChunks,
    });
}

async function uploadCachedEvidenceOnce(captureId) {
    if (!validEvidenceCaptureId(captureId)) {
        throw evidenceError('invalid_evidence_capture_id', 'local_evidence_invalid');
    }
    const paths = evidencePaths(captureId);
    if (localEvidenceCaptures.has(captureId)) {
        throw evidenceError('local_evidence_in_progress', 'local_evidence_in_progress');
    }
    let manifest;
    let clip;
    let manifestText;
    try {
        manifestText = await nodeFs.promises.readFile(paths.manifest, 'utf8');
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            if (nodeFs.existsSync(paths.directory)) {
                throw evidenceError('local_evidence_incomplete', 'local_evidence_incomplete');
            }
            throw evidenceError('local_evidence_missing', 'local_evidence_missing');
        }
        throw evidenceError('local_evidence_read_failed', 'local_evidence_read_failed');
    }
    try {
        manifest = JSON.parse(manifestText);
    } catch (_) {
        throw evidenceError('local_evidence_corrupt', 'local_evidence_corrupt');
    }
    try {
        clip = await nodeFs.promises.readFile(paths.clip);
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            throw evidenceError('local_evidence_corrupt', 'local_evidence_corrupt');
        }
        throw evidenceError('local_evidence_read_failed', 'local_evidence_read_failed');
    }
    try {
        if (!validLocalEvidenceManifest(manifest, captureId)
            || clip.length !== manifest.videoBytes) {
            throw evidenceError('local_evidence_corrupt', 'local_evidence_corrupt');
        }
        const clipSha256 = nodeCrypto.createHash('sha256').update(clip).digest('hex');
        const evidenceHash = nodeCrypto.createHash('sha256')
            .update('wails-evidence-v1\0')
            .update(clip)
            .digest('hex');
        if (clipSha256 !== manifest.clipSha256 || evidenceHash !== manifest.evidenceHash) {
            throw evidenceError('local_evidence_hash_mismatch', 'local_evidence_corrupt');
        }
        const response = cachedEvidenceUploadProtocol === 'legacy'
            ? await uploadCachedEvidenceLegacy(manifest, clip)
            : await send('evidenceUpload', {
                captureId,
                playerId: manifest.playerId,
                playerName: manifest.playerName,
                playerLicense: manifest.playerLicense,
                detectionType: manifest.detectionType,
                reason: manifest.reason,
                mimeType: manifest.mimeType,
                startedAt: manifest.startedAt,
                totalChunks: manifest.totalChunks,
                clipSha256,
                clipBase64: clip.toString('base64'),
            });
        if (!response
            || !validEvidenceUploadAck(response.data)
            || response.data.evidenceHash !== manifest.evidenceHash) {
            throw evidenceError(
                'remote_evidence_hash_mismatch',
                'remote_evidence_conflict'
            );
        }
        return response;
    } finally {
        if (clip) clip.fill(0);
    }
}

function uploadCachedEvidence(captureId) {
    if (!validEvidenceCaptureId(captureId)) {
        return Promise.reject(evidenceError(
            'invalid_evidence_capture_id',
            'local_evidence_invalid'
        ));
    }
    const existing = localEvidenceUploads.get(captureId);
    if (existing) return existing;
    const operation = uploadCachedEvidenceOnce(captureId);
    localEvidenceUploads.set(captureId, operation);
    return operation.finally(() => {
        if (localEvidenceUploads.get(captureId) === operation) {
            localEvidenceUploads.delete(captureId);
        }
    });
}

function deleteCachedEvidence(captureId) {
    if (!validEvidenceCaptureId(captureId)
        || localEvidenceCaptures.has(captureId)
        || localEvidenceUploads.has(captureId)) {
        return false;
    }
    let paths;
    try {
        paths = evidencePaths(captureId);
    } catch (_) {
        return false;
    }
    if (!nodeFs.existsSync(paths.directory)) return true;
    return removeLocalEvidenceDirectory(paths);
}

function settlePending(originSocket, requestId, type, ok, value) {
    if (typeof requestId !== 'string') return;
    const pending = pendingById.get(requestId);
    if (!pending
        || pending.type !== type
        || pending.socket !== originSocket
        || socket !== originSocket) {
        return;
    }
    pendingById.delete(requestId);
    clearTimeout(pending.expiresAt);
    if (ok) {
        if (type === 'getUpdate') {
            if (!validGetUpdateAck(value)) {
                pending.reject(new Error('invalid_get_update_ack'));
                abortSocketIfCurrent(originSocket, 'invalid_get_update_ack');
                return;
            }
            if (value.upToDate === false && !verifyBundle(value.bundle)) {
                pending.reject(new Error('invalid_update_bundle_signature'));
                abortSocketIfCurrent(originSocket, 'invalid_update_bundle_signature');
                return;
            }
        }
        if (type === 'evidenceUpload' && !validEvidenceUploadAck(value)) {
            pending.reject(new Error('invalid_evidence_upload_ack'));
            abortSocketIfCurrent(originSocket, 'invalid_evidence_upload_ack');
            return;
        }
        if (
            type === 'ban'
            && (
                !isPlainObject(value)
                || !hasOnlyKeys(value, new Set(['banId', 'appealDiscordUrl']))
                || typeof value.banId !== 'string'
                || value.banId.length < 1
                || value.banId.length > 128
                || (
                    value.appealDiscordUrl !== undefined
                    && value.appealDiscordUrl !== null
                    && (
                        typeof value.appealDiscordUrl !== 'string'
                        || value.appealDiscordUrl.length > 2048
                    )
                )
            )
        ) {
            pending.reject(new Error('invalid_ban_ack'));
            abortSocketIfCurrent(originSocket, 'invalid_ban_ack');
            return;
        }
        pending.resolve({ data: value });
    } else {
        pending.reject(new Error(typeof value === 'string' ? value.slice(0, 512) : 'remote_error'));
    }
}

function rejectAllPending(reason) {
    for (const [requestId, pending] of pendingById.entries()) {
        pendingById.delete(requestId);
        clearTimeout(pending.expiresAt);
        pending.reject(new Error(reason));
    }
}

function abortConnectAttempt(attempt, reason) {
    if (!attempt) return;
    if (activeConnectAttempt === attempt) activeConnectAttempt = null;
    attempt.pendingPushes.length = 0;
    attempt.pendingPushBytes = 0;
    if (socket === attempt.ws) {
        socket = null;
        sessionInfo = null;
        rejectAllPending('socket_closed');
    }
    if (attempt.ws) {
        try {
            attempt.ws.close(1000, String(reason || 'connect_aborted').slice(0, 100));
        } catch (_) {
            try { attempt.ws.terminate(); } catch (_) {}
        }
    }
}

function abortSocketIfCurrent(targetSocket, reason) {
    if (!targetSocket) return false;
    const attempt = activeConnectAttempt;
    if (attempt && attempt.ws === targetSocket) {
        abortConnectAttempt(attempt, reason);
        return true;
    }
    if (socket !== targetSocket) return false;
    socket = null;
    sessionInfo = null;
    rejectAllPending('socket_closed');
    try {
        targetSocket.close(1011, String(reason || 'socket_fault').slice(0, 100));
    } catch (_) {
        try { targetSocket.terminate(); } catch (_) {}
    }
    return true;
}

function connect(version) {
    if (activeConnectAttempt) {
        abortConnectAttempt(activeConnectAttempt, 'superseded_connect_attempt');
    }
    const attempt = {
        id: nodeCrypto.randomBytes(12).toString('hex'),
        ws: null,
        luaReady: false,
        pendingPushes: [],
        pendingPushBytes: 0
    };
    activeConnectAttempt = attempt;

    const operation = authRequest(version).then((auth) => {
        if (activeConnectAttempt !== attempt) throw new Error('connect_attempt_superseded');
        log('auth ok, session token acquired, opening websocket', `${wsUrl}/ws`);
        return new Promise((resolve, reject) => {
            let ws;
            const expectedProtocol = `wails-v${AUTH_PROTOCOL_VERSION}.auth.${auth.sessionToken}`;
            try {
                if (websocketSupportsHeaders) {
                    ws = new WebSocket(`${wsUrl}/ws`, {
                        maxPayload: MAX_INGRESS_WS_MESSAGE_BYTES,
                        perMessageDeflate: false,
                        headers: {
                            ...ingressHeaders,
                            Authorization: `Bearer ${auth.sessionToken}`
                        }
                    });
                } else {
                    // The standards WebSocket constructor ignores Node `ws` options and cannot
                    // send Authorization. Carry the one-time token as one strict subprotocol;
                    // ingress-api validates and echoes exactly this value during the upgrade.
                    ws = new WebSocket(
                        `${wsUrl}/ws`,
                        expectedProtocol
                    );
                }
            } catch (err) {
                log('failed to construct WebSocket:', err);
                reject(err);
                return;
            }
            attempt.ws = ws;
            // `ws` wraps every addEventListener registration in its own MessageEvent object.
            // The once-listener and the general listener therefore receive different wrapper
            // identities for the same wire frame; comparing the Event objects would make the
            // freshly accepted `connected` frame look like a duplicate and close the socket.
            let skipNextGeneralMessage = false;

            const onFirstMessage = (event) => {
                if (activeConnectAttempt !== attempt) {
                    try { ws.close(1000, 'stale_connect_attempt'); } catch (_) {}
                    return;
                }
                const rawMessage = websocketMessageText(event.data);
                if (rawMessage === null) {
                    abortConnectAttempt(attempt, 'first_message_too_large');
                    reject(new Error('first websocket message exceeded limit'));
                    return;
                }
                if (Buffer.byteLength(rawMessage, 'utf8') > MAX_CONNECTED_MESSAGE_BYTES) {
                    abortConnectAttempt(attempt, 'first_message_too_large');
                    reject(new Error('first websocket message exceeded connected-message limit'));
                    return;
                }
                log('websocket: first message received');
                let message;
                try {
                    message = JSON.parse(rawMessage);
                } catch (e) {
                    abortConnectAttempt(attempt, 'invalid_first_message');
                    reject(new Error('first websocket message was not JSON'));
                    return;
                }
                if (!validConnectedMessage(message)) {
                    abortConnectAttempt(attempt, 'invalid_connected_message');
                    reject(codedAuthError(
                        'auth_protocol_malformed',
                        'unexpected first websocket message'
                    ));
                    return;
                }
                // The general listener below is already registered and receives this same first
                // dispatch after the once-listener. Skip exactly that accepted frame; only a later
                // second `connected` frame is a protocol violation.
                skipNextGeneralMessage = true;
                sessionInfo = {
                    serverName: message.serverName,
                    protocolVersion: message.protocolVersion,
                    policySchemaVersion: message.policySchemaVersion,
                    sessionMode: message.sessionMode,
                    policyRevision: message.policyRevision,
                    configuration: message.configuration,
                    runtimeSettings: message.runtimeSettings,
                    gameplayProofEnabled: message.gameplayProofEnabled,
                    legacyDetectionPolicy: message.legacyDetectionPolicy
                };
                socket = ws;
                resolve({
                    connectionAttemptId: attempt.id,
                    serverName: sessionInfo.serverName,
                    protocolVersion: sessionInfo.protocolVersion,
                    policySchemaVersion: sessionInfo.policySchemaVersion,
                    sessionMode: sessionInfo.sessionMode,
                    policyRevision: sessionInfo.policyRevision,
                    configuration: sessionInfo.configuration,
                    runtimeSettings: sessionInfo.runtimeSettings,
                    gameplayProofEnabled: sessionInfo.gameplayProofEnabled,
                    legacyDetectionPolicy: sessionInfo.legacyDetectionPolicy,
                    latestVersion: auth.latestVersion
                });
            };

            ws.addEventListener('open', () => {
                if (!websocketSupportsHeaders && ws.protocol !== expectedProtocol) {
                    abortConnectAttempt(attempt, 'websocket_protocol_mismatch');
                    reject(new Error('websocket_protocol_mismatch'));
                    return;
                }
                log('websocket: open event fired');
            }, { once: true });
            ws.addEventListener('message', onFirstMessage, { once: true });
            ws.addEventListener('error', (event) => {
                log('websocket: error event', event.message || event);
                reject(new Error(event.message || 'websocket_error'));
            }, { once: true });

            ws.addEventListener('message', (event) => {
                if (event.data === undefined) return;
                if (skipNextGeneralMessage) {
                    skipNextGeneralMessage = false;
                    return;
                }
                // Every dispatch, including ACKs, is owned by the exact socket/attempt that
                // authenticated it. An already-queued event from a superseded socket must not
                // settle a new request or inject an unsolicited push into the replacement Lua
                // session.
                if (activeConnectAttempt !== attempt
                    || attempt.ws !== ws
                    || socket !== ws
                    || ws.readyState !== 1) {
                    try { ws.close(1000, 'stale_connect_attempt'); } catch (_) {}
                    return;
                }
                let message;
                const rawMessage = websocketMessageText(event.data);
                if (rawMessage === null) {
                    log('websocket: rejected oversized or unsupported message');
                    abortConnectAttempt(attempt, 'message_too_large');
                    return;
                }
                try {
                    message = JSON.parse(rawMessage);
                } catch (_) {
                    log('websocket: rejected malformed JSON message');
                    abortConnectAttempt(attempt, 'invalid_json');
                    return;
                }
                if (!message
                    || typeof message !== 'object'
                    || Array.isArray(message)
                    || typeof message.type !== 'string'
                    || message.type.length < 1
                    || message.type.length > 128
                    || !/^[A-Za-z0-9:_-]+$/.test(message.type)) {
                    log('websocket: rejected malformed message envelope');
                    abortConnectAttempt(attempt, 'invalid_message_envelope');
                    return;
                }
                if (message.type === 'connected') {
                    abortConnectAttempt(attempt, 'duplicate_connected_message');
                    return;
                }
                if (message.type === 'error') {
                    // Before evidenceUpload existed, ingress-api rejected an unknown message type
                    // before it could associate the error with a requestId, then closed with 1008.
                    // Accept only that exact authenticated legacy shape while a one-shot evidence
                    // request is pending. All other malformed error envelopes remain fail-closed.
                    if (
                        hasOnlyKeys(message, new Set(['type', 'error']))
                        && message.error === 'invalid_message_type'
                        && requireLegacyCachedEvidenceUpload(ws)
                    ) {
                        abortConnectAttempt(attempt, 'legacy_evidence_upload_required');
                        return;
                    }
                    if (
                        !hasOnlyKeys(message, new Set(['type', 'requestId', 'for', 'error']))
                        || !validRequestId(message.requestId)
                        || typeof message.for !== 'string'
                        || message.for.length < 1
                        || message.for.length > 64
                        || typeof message.error !== 'string'
                        || message.error.length < 1
                        || message.error.length > 512
                    ) {
                        abortConnectAttempt(attempt, 'invalid_error_response');
                        return;
                    }
                    settlePending(ws, message.requestId, message.for, false, message.error);
                } else if (message.type.endsWith(':ack')) {
                    if (
                        !hasOnlyKeys(message, new Set(['type', 'requestId', 'data']))
                        || !validRequestId(message.requestId)
                    ) {
                        abortConnectAttempt(attempt, 'invalid_ack_response');
                        return;
                    }
                    settlePending(ws, message.requestId, message.type.slice(0, -4), true, message.data);
                } else {
                    if (!ALLOWED_DOWNSTREAM_PUSH_TYPES.has(message.type)) {
                        log('ignored unknown downstream push type:', message.type);
                        return;
                    }
                    log('push message received:', message.type);
                    const serialized = JSON.stringify(message);
                    const serializedBytes = Buffer.byteLength(serialized, 'utf8');
                    if (serializedBytes > MAX_DOWNSTREAM_PUSH_BYTES) {
                        abortConnectAttempt(attempt, 'downstream_push_too_large');
                        return;
                    }
                    if (activeConnectAttempt === attempt && !attempt.luaReady) {
                        if (
                            attempt.pendingPushes.length >= MAX_BUFFERED_PRECOMMIT_PUSHES
                            || attempt.pendingPushBytes + serializedBytes > MAX_BUFFERED_PRECOMMIT_PUSH_BYTES
                        ) {
                            abortConnectAttempt(attempt, 'precommit_push_overflow');
                            return;
                        }
                        attempt.pendingPushes.push(serialized);
                        attempt.pendingPushBytes += serializedBytes;
                        return;
                    }
                    TriggerEvent('wails:push:' + message.type, internalEventCapability, serialized);
                }
            });

            ws.addEventListener('close', (event) => {
                log('websocket: closed', event && event.code, event && event.reason);
                // A deliberately closed stale socket must never clear a newer connection that
                // completed while its close event was still queued.
                if (activeConnectAttempt === attempt) activeConnectAttempt = null;
                if (socket === ws) {
                    socket = null;
                    sessionInfo = null;
                    rejectAllPending('socket_closed');
                }
            });
        });
    });
    return withTimeout(operation, 10000, 'connect').catch((error) => {
        abortConnectAttempt(attempt, 'connect_failed');
        throw error;
    });
}

function deliverResult(requestId, result) {
    TriggerEvent('wails:internal:result', internalEventCapability, requestId, JSON.stringify(result));
}

function deliver(requestId, promise) {
    safe(promise).then((result) => deliverResult(requestId, result));
}

// =============================================================================
// Auto-updater: Ed25519 signature verification for the update bundle (Node crypto; Lua has none)
// =============================================================================
// This is the entire security boundary of the auto-updater: an unsigned or tampered bundle must
// never reach Lua's SaveResourceFile, since a bypassed check here is remote code execution on
// every customer server. The public key is the Panel's signing key — fixed, embedded, never
// fetched over the network (fetching it would just move the trust problem, not solve it).
const WAILS_UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA9+McK+w8o7iH9XdclHLBxvL5lvi9Yz0KVcz/QT5aFSw=
-----END PUBLIC KEY-----`;

// Must reproduce the Panel's signing bytes byte-for-byte: sort files by path, keep only
// {path, contentBase64} per file (in that key order), then JSON.stringify({version, files})
// (in that key order too). Node's JSON.stringify preserves object insertion order, so the object
// literals below are built in the exact order the signer used.
function canonicalUpdateBytes(version, files) {
    const sortedFiles = files
        .slice()
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((f) => ({ path: f.path, contentBase64: f.contentBase64 }));
    return Buffer.from(JSON.stringify({ version, files: sortedFiles }));
}

function verifyBundle(bundle) {
    try {
        if (!validUpdateBundle(bundle)) return false;
        const canonicalBytes = canonicalUpdateBytes(bundle.version, bundle.files);
        return nodeCrypto.verify(null, canonicalBytes, WAILS_UPDATE_PUBLIC_KEY, Buffer.from(bundle.signature, 'base64'));
    } catch (e) {
        log('verifyBundle: error verifying signature:', e);
        return false;
    }
}

// =============================================================================
// Staff-only devlog envelope encryption (2026-07-24, user-requested). Every log/logOk/logWarn/
// logDev call in server.lua is buffered and periodically flushed here as a batch. Real envelope
// encryption, not just an access-control flag: the Panel's DB (or a compromised support/admin
// account without the private key) cannot read the message text on its own. Only Wails.CallIngress
// entry point.
//
// Deliberately RSA-OAEP + AES-256-GCM (both Node's own audited crypto, nothing hand-rolled) rather
// than a hand-rolled asymmetric scheme in Lua: Lua has no public-key primitive available, and
// porting one (Curve25519/RSA bignum arithmetic) would repeat the exact class of subtle,
// hard-to-catch bug the ChaCha20/Poly1305 heartbeat work just went through - Node's crypto module
// already exists and is trustworthy here, so this step happens in ingress.js (same FXServer
// process, no network hop needed to reach it from Lua) rather than in client.lua/server.lua.
// The public key below is safe to ship (obfuscated like the rest of this file, but that's not the
// security boundary - only ENCRYPTING is possible with a public key). The matching private key
// lives ONLY in the Panel backend's environment (DEVLOG_PRIVATE_KEY), never shipped anywhere.
const WAILS_DEVLOG_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAiJo1CGPiXkb4B0UYMgke
xED7wQBRXzeXwkujF7MjUI1hB/EDU2MG+iHuze/93Dp2p7xdLB1nO7oEE3FIcmLp
qDkVmC5wQljDJ9Wl/pTOi/vivg1joKNCPRHN1CK/7Ao6q2iSGTdUjt72HTvP4a9a
JepF10LVmXAudWBCcADVEGf1EKJrM+DI6JHOxRdg2iY4BsfjZmRKgew3pHFU1rSl
aEoYOS+lU2ItqD60fKknh4qbEk4ERMAibvh3Ync/iS6duFdDpgo9MSULmr/VB+zC
jJ1upK+pfOpoxrdqGW5VHXw0fvMdQ9KiLAxDsbMyllHDQl2NDE9XdHISwpYpNIEm
VPot6I539GrIYOZVAoE4caOwIiddEec+wwpI1febkzzJTijuo+gR0pbhq9zbPw9/
UHMmkxVJbr08r5SVhfTTVsx2TcVsIwGSOEYXK/gSYxN8Wp0/SyTbtHDILsc+dm5s
iDY1V8KziWtHYX9n3sdhGwafAMiebLD4v4UmIzUstk5zIslA3T0981zZ8QwXThTm
L3a88+yvIoswQ0W01ca8OGazSV0J1ruYWJWzteli5mJVPBMfbT/nhihtZEoLAovG
7YLWpJPPo/avasV8/uKhgFA/TAmiDdXdrbtXBKAsIoUMB/XVloGVemPCLLnlINx+
07GA3jEXAXGGe8uyUB8tcXUCAwEAAQ==
-----END PUBLIC KEY-----`;

// severityCounts stays outside the encrypted envelope on purpose: the Panel's health-status
// computation needs to know "were there recent errors" without decrypting every batch just to
// compute a badge - only the free-text message content (which could contain implementation detail
// or customer-specific data) is behind the RSA-wrapped key.
function encryptDevLogBatch(entries, scope = 'SERVER', playerLicense, playerName) {
    const plaintext = Buffer.from(JSON.stringify(entries), 'utf8');
    const aesKey = nodeCrypto.randomBytes(32);
    const iv = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', aesKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const encryptedKey = nodeCrypto.publicEncrypt(
        { key: WAILS_DEVLOG_PUBLIC_KEY, padding: nodeCrypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        aesKey
    );
    aesKey.fill(0);

    const severityCounts = {};
    for (const entry of entries) {
        const severity = typeof entry.severity === 'string' ? entry.severity : 'unknown';
        severityCounts[severity] = (severityCounts[severity] || 0) + 1;
    }

    const envelope = {
        encryptedKey: encryptedKey.toString('base64'),
        iv: iv.toString('base64'),
        ciphertext: ciphertext.toString('base64'),
        authTag: authTag.toString('base64'),
        severityCounts,
        entryCount: entries.length
    };
    if (scope === 'PLAYER') {
        if (typeof playerLicense !== 'string' || playerLicense.length === 0 || playerLicense.length > 256
            || typeof playerName !== 'string' || playerName.length === 0 || playerName.length > 128) {
            throw new Error('invalid_player_devlog_metadata');
        }
        envelope.scope = 'PLAYER';
        envelope.playerLicense = playerLicense;
        envelope.playerName = playerName;
    }
    return envelope;
}

registerPrivateExport('wailsConnect', (version, requestId) => deliver(requestId, connect(version)));
registerPrivateExport('wailsIsConnected', () => socket !== null && socket.readyState === 1);
registerPrivateExport('wailsResourceBootId', () => resourceBootId);
registerPrivateExport('wailsMarkAuthReady', (attemptId) => {
    const attempt = activeConnectAttempt;
    if (!attempt
        || !socket
        || attempt.ws !== socket
        || attempt.id !== attemptId
        || socket.readyState !== 1
        || attempt.luaReady) {
        return false;
    }
    attempt.luaReady = true;
    const pendingPushes = attempt.pendingPushes.splice(0);
    attempt.pendingPushBytes = 0;
    for (const serialized of pendingPushes) {
        let message;
        try {
            message = JSON.parse(serialized);
        } catch (_) {
            abortConnectAttempt(attempt, 'invalid_buffered_push');
            return false;
        }
        if (!message || !ALLOWED_DOWNSTREAM_PUSH_TYPES.has(message.type)) {
            abortConnectAttempt(attempt, 'invalid_buffered_push');
            return false;
        }
        TriggerEvent('wails:push:' + message.type, internalEventCapability, serialized);
    }
    return true;
});
registerPrivateExport('wailsDisconnect', (reason) => {
    if (activeConnectAttempt) {
        abortConnectAttempt(activeConnectAttempt, reason || 'local_resync');
        return true;
    }
    const active = socket;
    socket = null;
    sessionInfo = null;
    rejectAllPending('socket_closed');
    if (!active) return true;
    try {
        active.close(1000, String(reason || 'local_resync').slice(0, 100));
    } catch (_) {
        try { active.terminate(); } catch (_) {}
    }
    return true;
});
registerPrivateExport('wailsHeartbeat', (isOnline, playerCount, maxSlots, version, requestId) =>
    deliver(requestId, withTimeout(send('heartbeat', { isOnline, playerCount, maxSlots, version }), 10000, 'heartbeat'))
);
registerPrivateExport('wailsSyncPlayers', (playersJson, requestId) =>
    deliver(requestId, withTimeout(send('players', { players: JSON.parse(playersJson) }), 10000, 'players'))
);
registerPrivateExport('wailsSyncLiveState', (playersJson, requestId) =>
    deliver(requestId, withTimeout(send('playerState', { players: JSON.parse(playersJson) }), 10000, 'playerState'))
);
registerPrivateExport('wailsEvidenceStart', (payloadJson) => evidenceStart(JSON.parse(payloadJson)));
registerPrivateExport('wailsEvidenceChunk', (payloadJson) => evidenceChunk(JSON.parse(payloadJson)));
registerPrivateExport('wailsCreateEvidenceCaptureId', (playerId, timerValue) =>
    createEvidenceCaptureId(Number(playerId), Number(timerValue))
);
registerPrivateExport('wailsEvidenceFinalize', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(evidenceFinalize(JSON.parse(payloadJson)), 15000, 'evidenceFinalize'))
);
registerPrivateExport('wailsEvidenceAbort', (captureId) => abortLocalEvidenceCapture(captureId));
registerPrivateExport('wailsEvidenceUploadCached', (captureId, requestId) =>
    deliver(requestId, withTimeout(uploadCachedEvidence(captureId), 35000, 'evidenceUpload'))
);
registerPrivateExport('wailsEvidenceDeleteCached', (captureId) => deleteCachedEvidence(captureId));
registerPrivateExport('wailsSyncWebrtcEvent', (eventJson, requestId) =>
    deliver(requestId, withTimeout(send('webrtcClientEvent', JSON.parse(eventJson)), 10000, 'webrtcClientEvent'))
);
// This is intentionally NOT wailsSyncWebrtcEvent with a new eventType. The liveness-probe
// request is server-owned: a FiveM client may relay normal WebRTC signaling, but it must never be
// able to ask Panel browsers to open an automatic heartbeat-recovery stream for itself.
registerPrivateExport('wailsRequestHeartbeatWebrtcProbe', (probeJson, requestId) =>
    deliver(requestId, withTimeout(send('webrtcLivenessProbeRequest', JSON.parse(probeJson)), 10000, 'webrtcLivenessProbeRequest'))
);
registerPrivateExport('wailsReportBan', (banJson, requestId) =>
  deliver(requestId, withTimeout(send('ban', JSON.parse(banJson)), 10000, 'ban'))
);
registerPrivateExport('wailsUnban', (banId, requestId) =>
  deliver(requestId, withTimeout(send('unban', { banId }), 10000, 'unban'))
);
registerPrivateExport('wailsFetchBans', (requestId) =>
    deliver(requestId, withTimeout(send('getBans'), 10000, 'getBans'))
);
registerPrivateExport('wailsGetPolicy', (requestId) =>
    deliver(requestId, withTimeout(send('getPolicy'), 10000, 'getPolicy'))
);
registerPrivateExport('wailsReportLogs', (logsJson, requestId) =>
    deliver(requestId, withTimeout(send('logs', { logs: JSON.parse(logsJson) }), 10000, 'logs'))
);
// See the WAILS_DEVLOG_PUBLIC_KEY block above for why encryption happens here rather than in Lua.
registerPrivateExport('wailsReportDevLogs', (logsJson, scope, playerLicense, playerName, requestId) => {
    let entries;
    try {
        entries = JSON.parse(logsJson);
        if (!Array.isArray(entries) || entries.length === 0) throw new Error('invalid_logs_shape');
    } catch (e) {
        deliverResult(requestId, { ok: false, error: (e && e.message) || 'invalid_logs_json' });
        return;
    }

    let envelope;
    try {
        envelope = encryptDevLogBatch(entries, scope === 'PLAYER' ? 'PLAYER' : 'SERVER', playerLicense, playerName);
    } catch (e) {
        deliverResult(requestId, { ok: false, error: 'encrypt_failed: ' + ((e && e.message) || String(e)) });
        return;
    }

    deliver(requestId, withTimeout(send('devLogs', envelope), 10000, 'devLogs'));
});
registerPrivateExport('wailsReportHealth', (healthJson, requestId) =>
    deliver(requestId, withTimeout(send('healthReport', JSON.parse(healthJson)), 10000, 'healthReport'))
);
// Native-watch reports (see server.lua's native-watch section) — both client-relayed value changes
// and server-side client/server mismatch alerts flow through this one export.
registerPrivateExport('wailsReportNativeWatch', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('nativeWatch', JSON.parse(payloadJson)), 10000, 'nativeWatch'))
);
registerPrivateExport('wailsBlacklist', (reason, requestId) =>
    deliver(requestId, withTimeout(send('blacklist', { reason }), 10000, 'blacklist'))
);
// Resource integrity: Lua owns the trusted LoadResourceFile read; this captured Node crypto
// binding reduces each exact file to SHA-256 before JSON/WebSocket serialization. The Panel derives
// expected digests independently from its immutable signed release bundle.
registerPrivateExport('wailsHashIntegrityContent', (content) => {
    if (typeof content !== 'string'
        || Buffer.byteLength(content, 'utf8') > MAX_INTEGRITY_FILE_BYTES) {
        return null;
    }
    return nodeCrypto.createHash('sha256').update(content, 'utf8').digest('hex');
});

registerPrivateExport('wailsReportIntegrity', (payloadJson, requestId) => {
    let payload;
    try {
        if (
            typeof payloadJson !== 'string'
            || Buffer.byteLength(payloadJson, 'utf8') > MAX_REPORT_INTEGRITY_REQUEST_BYTES
        ) {
            throw new Error('integrity_payload_too_large');
        }
        payload = JSON.parse(payloadJson);
    } catch (error) {
        deliverResult(requestId, {
            ok: false,
            error: error && error.message === 'integrity_payload_too_large'
                ? 'integrity_payload_too_large'
                : 'invalid_integrity_payload'
        });
        return;
    }
    deliver(
        requestId,
        withTimeout(send('reportIntegrity', payload), 15000, 'reportIntegrity')
    );
});

// Deliberately NOT using deliver()/safe() here: an invalid signature is a successful round-trip
// (the Panel answered fine), not a rejected promise, so it needs its own { ok: false, error }
// shape rather than safe()'s generic resolve/reject mapping — and the files must never be handed
// to Lua unless verifyBundle() returned true.
registerPrivateExport('wailsGetUpdate', (currentVersion, requestId) => {
    withTimeout(send('getUpdate', { currentVersion }), 15000, 'getUpdate').then(
        (ack) => {
            try {
                const data = ack && ack.data;
                if (!validGetUpdateAck(data)) {
                    deliverResult(requestId, { ok: false, error: 'invalid update acknowledgement' });
                    return;
                }
                if (data.upToDate === true) {
                    deliverResult(requestId, { ok: true, upToDate: true });
                    return;
                }
                const bundle = data.bundle;
                if (!verifyBundle(bundle)) {
                    log('wailsGetUpdate: bundle signature verification FAILED, rejecting update');
                    deliverResult(requestId, { ok: false, error: 'bundle signature verification failed' });
                    return;
                }
                // Verified above over the base64 form — only decode to text now that it's trusted.
                const files = bundle.files.map((f) => ({
                    path: f.path,
                    content: Buffer.from(f.contentBase64, 'base64').toString('utf8')
                }));
                deliverResult(requestId, { ok: true, upToDate: false, version: bundle.version, files });
            } catch (e) {
                log('wailsGetUpdate: error processing update response:', e);
                deliverResult(requestId, { ok: false, error: (e && e.message) || String(e) });
            }
        },
        (err) => {
            deliverResult(requestId, { ok: false, error: (err && err.message) || String(err) });
        }
    );
});

// =============================================================================
// Secure client transport v2
//
// Kept in THIS file deliberately: FXServer evaluates server-side JavaScript files in one shared
// scope, so a second script declaring Node bindings such as `const crypto` collides at load time.
// The IIFE gives the transport its own lexical namespace while reusing ingress.js's crypto import.
// =============================================================================
const WailsTransportV2 = (() => {
    const PROTOCOL_VERSION = 2;
    const AUTH_TAG_BYTES = 16;
    const IV_PREFIX_BYTES = 4;
    const REPLAY_WINDOW_BITS = 64n;
    const REPLAY_MASK = (1n << REPLAY_WINDOW_BITS) - 1n;
    const MAX_FRAME_JSON_BYTES = 192 * 1024;
    // `frame.c` includes the 16-byte GCM tag. Keep the full decoded field within the browser's
    // matching 128 KiB cap, and leave headroom for the encrypted/plaintext envelope.
    const MAX_CIPHERTEXT_BYTES = 128 * 1024;
    const MAX_PLAINTEXT_BYTES = 120 * 1024;
    const MAX_FRAMES_PER_WINDOW = 1200;
    const MAX_FRAME_BYTES_PER_WINDOW = 4 * 1024 * 1024;
    const FRAME_RATE_WINDOW_MS = 10000;
    const KIND_LIMITS = Object.freeze({
        transport_ready: Object.freeze({ maxBytes: 8 * 1024, burst: 6 }),
        live_state: Object.freeze({ maxBytes: 64 * 1024, burst: 20 }),
        detection_report: Object.freeze({ maxBytes: 16 * 1024, burst: 12 }),
        webrtc_client_event: Object.freeze({ maxBytes: 128 * 1024, burst: 60 }),
        evidence_upload: Object.freeze({ maxBytes: 96 * 1024, burst: 4, evidenceBurst: 20 }),
        native_watch: Object.freeze({ maxBytes: 64 * 1024, burst: 60 }),
        native_invariant: Object.freeze({ maxBytes: 16 * 1024, burst: 12 }),
    });
    const MAX_UINT64 = (1n << 64n) - 1n;
    // Keep carrier names within conservative lengths while retaining distinct lanes for selective
    // event-hook tests. A lane number in a timeout only identifies the last routed challenge; it
    // does not by itself prove that the carrier length caused the failure.
    const LANE_LENGTHS = Object.freeze([32, 48, 64]);
    // Client liveness heartbeat (2026-07-24, redesigned) - authenticate-only via a keyed Poly1305
    // MAC, no encryption at all: the heartbeat's counter has no confidentiality requirement, only
    // authenticity, so there is no reason to run it through a cipher. Poly1305 needs a genuinely
    // fresh, uniformly random 32-byte one-time key per message (reusing one across messages is a
    // known break) - rather than derive that per-message from a long-term secret (which would need
    // a cipher/hash again, just moving the complexity), the server pre-generates real CSPRNG keys
    // and hands them out ahead of use. Client and server both index into this array by
    // (counter - batch start) rather than consuming it as a FIFO queue, so a single lost heartbeat
    // packet cannot desync the two sides - see server.lua's mirrored comment for why that matters.
    // Sized for a ~640s (~10.7min) real-time buffer at client.lua's HEARTBEAT_SEND_INTERVAL_MS
    // (2026-07-24: 320 * 2000ms, kept the same as the original 128 * 5000ms when the send interval
    // was lowered) - scale this together with that constant if it ever changes again.
    const HEARTBEAT_KEY_INITIAL_BATCH_SIZE = 320;
    const HEARTBEAT_KEY_REFILL_BATCH_SIZE = 320;

    function randomEventName(length) {
        let value = '';
        while (value.length < length) value += nodeCrypto.randomBytes(length).toString('hex');
        return value.slice(0, length);
    }

    // Registered once per resource boot. Per-player keys/sessions remain independent even though
    // the opaque carrier names are shared; registering new handlers per join would leak handlers.
    const C2S_LANES = Object.freeze(LANE_LENGTHS.map(randomEventName));
    const S2C_LANES = Object.freeze(LANE_LENGTHS.map(randomEventName));
    const sessions = new Map();

    function randomUint64Start() {
        return BigInt('0x' + nodeCrypto.randomBytes(6).toString('hex')) + 1n;
    }

    function deriveKey(secret, sessionId, direction) {
        return Buffer.from(nodeCrypto.hkdfSync(
            'sha256',
            secret,
            Buffer.from(sessionId, 'hex'),
            Buffer.from(`wails-transport-v2:${direction}`, 'utf8'),
            32
        ));
    }

    function buildAad(sessionId, epoch, sequence, laneIndex) {
        return Buffer.from(`${PROTOCOL_VERSION}|${sessionId}|${epoch}|${sequence}|${laneIndex}`, 'utf8');
    }

    function ivFor(prefix, sequence) {
        const iv = Buffer.alloc(12);
        prefix.copy(iv, 0);
        iv.writeBigUInt64BE(sequence, IV_PREFIX_BYTES);
        return iv;
    }

    function timingSafeBufferEqual(a, b) {
        return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && nodeCrypto.timingSafeEqual(a, b);
    }

    function strictBase64(value, maxBytes) {
        if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(maxBytes / 3) * 4 + 8) return null;
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
        const decoded = Buffer.from(value, 'base64');
        if (decoded.length === 0 || decoded.length > maxBytes) return null;
        return decoded;
    }

    function parseSequence(value) {
        if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
        try {
            const sequence = BigInt(value);
            return sequence >= 0n && sequence <= MAX_UINT64 ? sequence : null;
        } catch (_) {
            return null;
        }
    }

    function canAcceptSequence(replay, sequence) {
        if (sequence > replay.max) return true;
        const distance = replay.max - sequence;
        if (distance >= REPLAY_WINDOW_BITS) return false;
        return (replay.bitmap & (1n << distance)) === 0n;
    }

    function commitSequence(replay, sequence) {
        if (sequence > replay.max) {
            const shift = sequence - replay.max;
            replay.bitmap = shift >= REPLAY_WINDOW_BITS
                ? 1n
                : ((replay.bitmap << shift) | 1n) & REPLAY_MASK;
            replay.max = sequence;
            return;
        }
        replay.bitmap |= 1n << (replay.max - sequence);
    }

    function paddedPlaintext(kind, body) {
        const message = { t: kind, b: body, p: '' };
        let encoded = JSON.stringify(message);
        if (encoded.length > 2048) return Buffer.from(encoded, 'utf8');
        const buckets = [384, 768, 1536, 3072, 6144, 12288, 24576];
        const target = buckets.find((size) => size >= encoded.length + 32)
            || Math.ceil((encoded.length + 32) / 1024) * 1024;
        const needed = Math.max(0, target - encoded.length - 2);
        if (needed > 0) {
            message.p = nodeCrypto.randomBytes(Math.ceil(needed * 0.75) + 2).toString('base64').slice(0, needed);
            encoded = JSON.stringify(message);
        }
        return Buffer.from(encoded, 'utf8');
    }

    function newSession(src) {
        const secret = nodeCrypto.randomBytes(32);
        const sessionId = nodeCrypto.randomBytes(16).toString('hex');
        const c2sStart = randomUint64Start();
        const s2cStart = randomUint64Start();
        const epoch = nodeCrypto.randomBytes(4).readUInt32BE(0) || 1;
        const session = {
            src,
            sessionId,
            epoch,
            secret,
            c2sKey: deriveKey(secret, sessionId, 'c2s'),
            s2cKey: deriveKey(secret, sessionId, 's2c'),
            c2sPrefix: nodeCrypto.randomBytes(IV_PREFIX_BYTES),
            s2cPrefix: nodeCrypto.randomBytes(IV_PREFIX_BYTES),
            c2sStart,
            s2cNext: s2cStart,
            s2cStart,
            c2sReplay: { max: c2sStart - 1n, bitmap: 0n },
            frameWindowAt: Date.now(),
            frameCount: 0,
            frameBytes: 0,
            kindWindows: new Map(),
            evidenceWindow: null,
            // One-time Poly1305 key batch for the client's own liveness heartbeat (separate from the
            // AES-GCM transport above) - real per-session CSPRNG output instead of a hardcoded
            // constant or a derived key. Node's crypto.randomBytes, same trust level as the
            // transport secret itself; Lua's math.random is not used here on purpose (see
            // server.lua's generateToken comment). Generated once up front so a redundant
            // sendClientInit re-fire (see wailsHeartbeatKeyBatch below) returns the same batch
            // instead of silently rotating it out from under an already-running heartbeat thread -
            // the same bug class server.lua's own comment on this describes for the old design.
            heartbeatKeyBatch: Array.from({ length: HEARTBEAT_KEY_INITIAL_BATCH_SIZE }, () => nodeCrypto.randomBytes(32)),
        };
        sessions.set(src, session);
        return session;
    }

    function getOrCreateSession(src) {
        if (!Number.isInteger(src) || src <= 0) return null;
        return sessions.get(src) || newSession(src);
    }

    function destroySession(src) {
        const session = sessions.get(src);
        if (!session) return false;
        if (session.evidenceWindow) {
            abortLocalEvidenceCapture(session.evidenceWindow.captureId);
            session.evidenceWindow = null;
        }
        session.secret.fill(0);
        session.c2sKey.fill(0);
        session.s2cKey.fill(0);
        session.c2sPrefix.fill(0);
        session.s2cPrefix.fill(0);
        for (const key of session.heartbeatKeyBatch) key.fill(0);
        sessions.delete(src);
        return true;
    }

    function setEvidenceWindow(src, captureId, enabled) {
        const session = sessions.get(src);
        if (!session) return false;
        if (typeof captureId !== 'string'
            || captureId.length > 96
            || !/^\d+-\d+-\d+$/.test(captureId)
            || typeof enabled !== 'boolean') {
            return false;
        }
        if (!enabled) {
            if (
                !session.evidenceWindow
                || session.evidenceWindow.epoch !== session.epoch
                || session.evidenceWindow.captureId !== captureId
            ) {
                return false;
            }
            session.evidenceWindow = null;
            session.kindWindows.delete('evidence_upload:window');
            abortLocalEvidenceCapture(captureId);
            return true;
        }
        if (session.evidenceWindow) {
            return session.evidenceWindow.epoch === session.epoch
                && session.evidenceWindow.captureId === captureId;
        }
        session.evidenceWindow = { captureId, epoch: session.epoch };
        session.kindWindows.delete('evidence_upload:window');
        return true;
    }

    function publicSessionConfig(session) {
        return {
            protocolVersion: PROTOCOL_VERSION,
            sessionId: session.sessionId,
            epoch: session.epoch,
            secretBase64: session.secret.toString('base64'),
            c2sStartSequence: session.c2sStart.toString(),
            s2cStartSequence: session.s2cStart.toString(),
            c2sIvPrefixBase64: session.c2sPrefix.toString('base64'),
            s2cIvPrefixBase64: session.s2cPrefix.toString('base64'),
            c2sLanes: C2S_LANES,
            s2cLanes: S2C_LANES,
        };
    }

    function rateAllowed(session, frameBytes) {
        const now = Date.now();
        const elapsed = now - session.frameWindowAt;
        // Wall-clock corrections must not pin a session inside an old exhausted window. A
        // backwards NTP/manual clock step starts a fresh bounded window just like an elapsed one.
        if (elapsed < 0 || elapsed >= FRAME_RATE_WINDOW_MS) {
            session.frameWindowAt = now;
            session.frameCount = 0;
            session.frameBytes = 0;
        }
        if (session.frameBytes + frameBytes > MAX_FRAME_BYTES_PER_WINDOW) return false;
        session.frameCount += 1;
        session.frameBytes += frameBytes;
        return session.frameCount <= MAX_FRAMES_PER_WINDOW;
    }

    function kindRateAllowed(session, kind, body, plaintextBytes) {
        const limit = KIND_LIMITS[kind];
        if (!limit) return { ok: false, error: 'unsupported_message_type' };
        if (plaintextBytes > limit.maxBytes) return { ok: false, error: 'message_kind_too_large' };
        const evidenceWindowMatches = kind === 'evidence_upload'
            && session.evidenceWindow
            && session.evidenceWindow.epoch === session.epoch
            && isPlainObject(body)
            && body.captureId === session.evidenceWindow.captureId;
        const burst = evidenceWindowMatches ? limit.evidenceBurst : limit.burst;
        const now = Date.now();
        const bucketKey = evidenceWindowMatches ? `${kind}:window` : kind;
        let bucket = session.kindWindows.get(bucketKey);
        if (!bucket || now - bucket.windowAt < 0 || now - bucket.windowAt >= FRAME_RATE_WINDOW_MS) {
            bucket = { windowAt: now, count: 0 };
            session.kindWindows.set(bucketKey, bucket);
        }
        if (bucket.count >= burst) return { ok: false, error: 'message_kind_rate_exceeded' };
        bucket.count += 1;
        return { ok: true };
    }

    function encryptServerFrame(session, kind, body, laneIndex) {
        if (!Number.isInteger(laneIndex) || laneIndex < 0 || laneIndex >= S2C_LANES.length) return null;
        const sequence = session.s2cNext;
        if (sequence > MAX_UINT64) return null;
        session.s2cNext += 1n;

        const iv = ivFor(session.s2cPrefix, sequence);
        const aad = buildAad(session.sessionId, session.epoch, sequence.toString(), laneIndex);
        const plaintext = paddedPlaintext(kind, body);
        if (plaintext.length > MAX_PLAINTEXT_BYTES) return null;
        const cipher = nodeCrypto.createCipheriv('aes-256-gcm', session.s2cKey, iv, { authTagLength: AUTH_TAG_BYTES });
        cipher.setAAD(aad);
        const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const ciphertext = Buffer.concat([encrypted, cipher.getAuthTag()]);
        if (ciphertext.length > MAX_CIPHERTEXT_BYTES) return null;
        const frameJson = JSON.stringify({
            v: PROTOCOL_VERSION,
            sid: session.sessionId,
            e: session.epoch,
            q: sequence.toString(),
            l: laneIndex,
            i: iv.toString('base64'),
            c: ciphertext.toString('base64'),
        });
        return Buffer.byteLength(frameJson, 'utf8') <= MAX_FRAME_JSON_BYTES ? frameJson : null;
    }

    function emitViolation(src, reason, detail, authenticated, sessionId, sessionEpoch) {
        if (typeof emit !== 'function') return;
            emit(
                'wails:transport:v2:violation',
                internalEventCapability,
                src,
                String(reason).slice(0, 64),
                String(detail || '').slice(0, 160),
                authenticated === true,
                typeof sessionId === 'string' ? sessionId : null,
                Number.isInteger(sessionEpoch) ? sessionEpoch : null
            );
    }

    function decryptClientFrame(src, laneIndex, frameJson) {
        if (typeof frameJson !== 'string' || frameJson.length === 0 || frameJson.length > MAX_FRAME_JSON_BYTES) {
            return { ok: false, authenticated: false, error: 'invalid_frame_size' };
        }
        const frameBytes = Buffer.byteLength(frameJson, 'utf8');
        if (frameBytes > MAX_FRAME_JSON_BYTES) {
            return { ok: false, authenticated: false, error: 'invalid_frame_size' };
        }
        const session = sessions.get(src);
        if (!session) return { ok: false, authenticated: false, ignored: true, error: 'no_session' };
        if (!rateAllowed(session, frameBytes)) {
            return { ok: false, authenticated: false, error: 'frame_rate_exceeded' };
        }

        let frame;
        try { frame = JSON.parse(frameJson); } catch (_) {
            return { ok: false, authenticated: false, error: 'invalid_frame_json' };
        }
        if (!hasOnlyKeys(frame, new Set(['v', 'sid', 'e', 'q', 'l', 'i', 'c']))) {
            return { ok: false, authenticated: false, error: 'invalid_frame_envelope' };
        }
        if (!frame || frame.v !== PROTOCOL_VERSION || frame.sid !== session.sessionId || frame.e !== session.epoch) {
            return { ok: false, authenticated: false, ignored: true, error: 'session_mismatch' };
        }
        if (frame.l !== laneIndex) return { ok: false, authenticated: false, error: 'lane_mismatch' };

        const sequence = parseSequence(frame.q);
        if (sequence === null || sequence < session.c2sStart) {
            return { ok: false, authenticated: false, error: 'invalid_sequence' };
        }
        if (!canAcceptSequence(session.c2sReplay, sequence)) {
            return { ok: false, authenticated: false, error: 'replay' };
        }

        const iv = strictBase64(frame.i, 12);
        const ciphertextAndTag = strictBase64(frame.c, MAX_CIPHERTEXT_BYTES);
        if (!iv || iv.length !== 12 || !ciphertextAndTag || ciphertextAndTag.length <= AUTH_TAG_BYTES) {
            return { ok: false, authenticated: false, error: 'invalid_ciphertext' };
        }
        if (!timingSafeBufferEqual(iv, ivFor(session.c2sPrefix, sequence))) {
            return { ok: false, authenticated: false, error: 'iv_mismatch' };
        }

        const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - AUTH_TAG_BYTES);
        const tag = ciphertextAndTag.subarray(ciphertextAndTag.length - AUTH_TAG_BYTES);
        const aad = buildAad(session.sessionId, session.epoch, sequence.toString(), laneIndex);

        let plaintext;
        try {
            const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', session.c2sKey, iv, { authTagLength: AUTH_TAG_BYTES });
            decipher.setAAD(aad);
            decipher.setAuthTag(tag);
            plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch (_) {
            return { ok: false, authenticated: false, error: 'auth_failed' };
        }
        if (plaintext.length > MAX_PLAINTEXT_BYTES) {
            return { ok: false, authenticated: true, error: 'plaintext_too_large' };
        }

        let message;
        try { message = JSON.parse(plaintext.toString('utf8')); } catch (_) {
            return { ok: false, authenticated: true, error: 'invalid_plaintext' };
        }
        if (
            !hasOnlyKeys(message, new Set(['t', 'b', 'p']))
            || typeof message.p !== 'string'
            || typeof message.t !== 'string'
            || !/^[a-z0-9_:-]{1,64}$/.test(message.t)
        ) {
            return { ok: false, authenticated: true, error: 'invalid_message_type' };
        }
        if (!isPlainObject(message.b)) {
            return { ok: false, authenticated: true, error: 'invalid_message_body' };
        }
        const kindBudget = kindRateAllowed(session, message.t, message.b, plaintext.length);
        if (!kindBudget.ok) {
            // A valid peer can exceed a rate bucket because of queue retries or a rolling-deploy
            // regression. It is reconnect-only evidence, never sufficient for permanent
            // enforcement. Authenticated semantic/size violations remain enforceable.
            return {
                ok: false,
                authenticated: kindBudget.error !== 'message_kind_rate_exceeded',
                error: kindBudget.error,
            };
        }

        commitSequence(session.c2sReplay, sequence);
        return {
            ok: true,
            kind: message.t,
            body: message.b,
            meta: { lane: laneIndex + 1, sequence: sequence.toString(), sessionId: session.sessionId, epoch: session.epoch },
        };
    }

    function handleClientFrame(src, laneIndex, frameJson) {
        const eventSession = sessions.get(src);
        const result = decryptClientFrame(src, laneIndex, frameJson);
        if (result.ok) {
            if (typeof emit === 'function') {
                emit(
                    'wails:transport:v2:message',
                    internalEventCapability,
                    src,
                    result.kind,
                    JSON.stringify(result.body),
                    JSON.stringify(result.meta)
                );
            }
            return result;
        }
        if (!result.ignored) {
            emitViolation(
                src,
                result.error,
                `lane=${laneIndex + 1}`,
                result.authenticated === true,
                eventSession?.sessionId,
                eventSession?.epoch
            );
        }
        return result;
    }

    registerPrivateExport('wailsTransportCreateSession', (sourceValue) => {
        const session = getOrCreateSession(Number(sourceValue));
        return session ? JSON.stringify(publicSessionConfig(session)) : null;
    });
    // Deliberately its own export rather than folded into publicSessionConfig()/transportConfigJson:
    // that JSON also gets relayed verbatim to the NUI/browser for the AES-GCM WebCrypto import (see
    // client.lua's installTransportConfig), and the heartbeat below is a fully separate mechanism
    // from that transport. getOrCreateSession() reuses the same session record, so this always
    // returns the same batch for the lifetime of one session, not a fresh one per call - a
    // redundant sendClientInit re-fire (playerJoining + the client's own wails:requestInit both
    // fire on every normal join) must see the identical batch, or server.lua's own idempotency
    // check for "did the session actually change" would misfire (see its comment on this).
    registerPrivateExport('wailsHeartbeatKeyBatch', (sourceValue) => {
        const session = getOrCreateSession(Number(sourceValue));
        return session ? JSON.stringify(session.heartbeatKeyBatch.map((k) => k.toString('hex'))) : null;
    });
    // Called by server.lua after an already-authenticated heartbeat reaches the low-water mark -
    // never by the NUI/AES control route. Always appends genuinely fresh keys, unlike the
    // idempotent initial batch above. Returns only the newly appended keys, not the full history;
    // server.lua appends the raw keys before sending this JSON directly to the client. Do not also
    // retain every refill in this Node session: redundant wailsHeartbeatKeyBatch calls only need
    // the immutable initial fingerprint/batch, while Lua owns the live append/compaction state.
    registerPrivateExport('wailsHeartbeatKeyRefill', (sourceValue) => {
        const session = sessions.get(Number(sourceValue));
        if (!session) return null;
        const fresh = Array.from({ length: HEARTBEAT_KEY_REFILL_BATCH_SIZE }, () => nodeCrypto.randomBytes(32));
        const payload = JSON.stringify(fresh.map((k) => k.toString('hex')));
        for (const key of fresh) key.fill(0);
        return payload;
    });
    registerPrivateExport('wailsTransportDestroySession', (sourceValue) => destroySession(Number(sourceValue)));
    registerPrivateExport('wailsTransportHasSession', (sourceValue) => sessions.has(Number(sourceValue)));
    // Evidence gets a higher per-kind burst only while server.lua has explicitly opened this
    // exact capture on this exact transport session. An injected client cannot call private CFX
    // exports cross-resource or select its own high-budget capture id.
    registerPrivateExport('wailsTransportSetEvidenceWindow', (sourceValue, captureId, enabled) =>
        setEvidenceWindow(Number(sourceValue), captureId, enabled)
    );
    registerPrivateExport('wailsTransportSendControl', (sourceValue, kind, bodyJson, laneValue) => {
        const src = Number(sourceValue);
        const session = sessions.get(src);
        const laneIndex = Number(laneValue) - 1;
        if (!session || typeof kind !== 'string' || typeof bodyJson !== 'string') return false;
        let body;
        try { body = JSON.parse(bodyJson); } catch (_) { return false; }
        if (!body || typeof body !== 'object') return false;
        const frameJson = encryptServerFrame(session, kind, body, laneIndex);
        if (!frameJson || typeof emitNet !== 'function') return false;
        emitNet(S2C_LANES[laneIndex], src, frameJson);
        return true;
    });

    if (typeof onNet === 'function') {
        C2S_LANES.forEach((eventName, laneIndex) => {
            onNet(eventName, (frameJson) => {
                const src = Number(global.source);
                if (!Number.isInteger(src) || src <= 0) return;
                handleClientFrame(src, laneIndex, frameJson);
            });
        });
    }

    return Object.freeze({
        PROTOCOL_VERSION,
        C2S_LANES,
        S2C_LANES,
        validRuntimeSettings,
        deriveKey,
        buildAad,
        ivFor,
        canAcceptSequence,
        commitSequence,
        newSession,
        getOrCreateSession,
        destroySession,
        setEvidenceWindow,
        publicSessionConfig,
        encryptServerFrame,
        decryptClientFrame,
        handleClientFrame,
    });
})();

// Node-only regression-test surface. CFX uses the exports registered above.
if (
    typeof module !== 'undefined'
    && module.exports
    && (typeof global.GetCurrentResourceName !== 'function'
        || global.__WAILS_INSTALLATION_IDENTITY_REGRESSION__ === true)
) {
    module.exports = Object.freeze({
        ...WailsTransportV2,
        installationIdentityStorageTest: Object.freeze({
            sealInstallationPrivateKey,
            unsealInstallationPrivateKey,
            buildInstallationIdentity,
            getInstallationIdentity,
            hasInstallationIdentityCandidate,
            promoteInstallationIdentityCandidate,
            discardInstallationIdentityCandidate
        })
    });
}
