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

// Resources already running while this file loads (Wails' first script) were started before Wails:
// earlier in server.cfg, or as a dependency. The Auto Clientloader never converts those. Recorded
// once per server boot: GlobalState outlives a `restart Wails` - when everything is running - but
// not a server restart, so a hot restart reuses the real boot order. null = unknown, which makes
// the installer refuse every conversion.
const STARTED_BEFORE_WAILS_KEY = 'wails:startedBeforeWails';
const startedBeforeWails = (() => {
    const validName = (name) => typeof name === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(name);
    try {
        const stored = global.GlobalState ? global.GlobalState[STARTED_BEFORE_WAILS_KEY] : undefined;
        if (Array.isArray(stored) && stored.length <= 2048 && stored.every(validName)) return stored;
        const self = global.GetCurrentResourceName();
        const total = Number(global.GetNumResources());
        if (!Number.isSafeInteger(total) || total < 0 || total > 2048) return null;
        const names = [];
        for (let index = 0; index < total; index += 1) {
            const name = global.GetResourceByFindIndex(index);
            if (!validName(name) || name === self) continue;
            const state = global.GetResourceState(name);
            if (state === 'started' || state === 'starting') names.push(name);
        }
        if (global.GlobalState) global.GlobalState[STARTED_BEFORE_WAILS_KEY] = names;
        return names;
    } catch (_) {
        return null;
    }
})();
// Cloudflare's machine-ingress allow rule recognises the same client identity used by the
// previous Wails resource. Keep these headers on BOTH the HTTP auth request and the WebSocket
// upgrade; otherwise auth can succeed while the subsequent /ws handshake is challenged.
const ingressHeaders = Object.freeze({
    'User-Agent': 'WAILSONTOPBABY',
    'X-Wails-Verify': '1'
});
// v5: the /auth handshake and every WebSocket frame after it are wrapped in the control-plane
// crypto layer below (X25519 ECDH, Ed25519-signed by the server, AES-256-GCM) — see
// Panel/apps/ingress-api/src/control-plane-crypto.ts for the server half and the full threat
// model. An older resource (still plaintext v4) self-heals through the exact same
// protocol_upgrade_required -> legacy-update-only -> signed-bundle-download path any older
// version has always used; nothing about that path changes here.
const AUTH_PROTOCOL_VERSION = 5;
const POLICY_SCHEMA_VERSION = 1;
const AUTH_CAPABILITIES = Object.freeze([
    'policy-over-websocket-v1',
    'signed-update-only-v1',
    'evidence-one-shot-v1',
    'control-plane-crypto-v1'
]);

let socket = null;
let sessionInfo = null;
// True after the panel closed the current socket with 1012 (Service Restart) because it is being
// updated. The close frame is not authenticated, so this only changes console wording in server.lua.
let lastCloseWasPanelUpdate = false;
// The current socket's control-plane WebSocket crypto state (see performControlPlaneKeyExchange
// and connect() below) — null exactly when `socket` is a legacy-update (protocolVersion 3)
// connection, which never runs the key exchange and stays plaintext by design. Reset alongside
// `socket`/`sessionInfo` at every one of their reset sites so the three can never point at
// different connections.
let controlPlaneState = null;
// The socket on which the Panel sent `ingame:refresh`. Only that proves its ingress-api answers
// `ingameQuery`; an older one closes the socket on the unknown message type.
let ingameSupportedSocket = null;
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
// Sized off the largest frame the Panel can legitimately send, which is the signed update bundle
// ACK - every other inbound frame is orders of magnitude smaller. The whole obfuscated resource
// travels in that one JSON message, so this has to clear MAX_UPDATE_BUNDLE_BASE64_BYTES plus the
// envelope or `ws` closes the socket with 1009 before a single byte reaches validUpdateBundle. At
// 3 MiB it did exactly that: the release outgrew the cap, every boot lost its socket inside the
// update preflight, and the resource looped "signed update preflight unavailable" forever.
const MAX_INGRESS_WS_MESSAGE_BYTES = 32 * 1024 * 1024;
const MAX_DOWNSTREAM_PUSH_BYTES = 128 * 1024;
const MAX_PENDING_ACKS = 128;
const RESERVED_CRITICAL_ACKS = 24;
const MAX_OUTBOUND_REQUEST_BYTES = 512 * 1024;
// Integrity carries only one SHA-256 digest per fixed runtime file. Keep its dedicated ceiling
// tight so a compromised licensed resource cannot turn this boot-only path back into a bulk upload.
const MAX_REPORT_INTEGRITY_REQUEST_BYTES = 16 * 1024;
const MAX_INTEGRITY_FILE_BYTES = 25 * 1024 * 1024;
const MAX_OUTBOUND_UNACKNOWLEDGED_BYTES = 16 * 1024;
const MAX_SOCKET_BUFFERED_BYTES = 8 * 1024 * 1024;
const MAX_ACTIVE_EVIDENCE_CAPTURES = 4;
const MAX_EVIDENCE_CAPTURE_BYTES = 4 * 1024 * 1024;
const MAX_EVIDENCE_CHUNK_BYTES = 32 * 1024;
const MAX_EVIDENCE_CAPTURE_CHUNKS = 256;
const MAX_EVIDENCE_CAPTURE_AGE_MS = 90_000;
const MAX_EVIDENCE_SPOOL_ENTRIES = 205;
const MAX_EVIDENCE_SPOOL_BYTES = 256 * 1024 * 1024;
const EVIDENCE_INCOMPLETE_TTL_MS = 15 * 60 * 1000;
const EVIDENCE_ORPHAN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVIDENCE_UPLOAD_REQUEST_BYTES = 6 * 1024 * 1024;
const MAX_UPDATE_BUNDLE_FILES = 250;
// Base64 budget across the whole bundle. Deliberately the exact base64 expansion of server.lua's
// UPDATE_LIMITS.maxTotalBytes (18 MiB raw * 4/3), so the two gates agree instead of one silently
// being the real limit. Raising this WITHOUT raising MAX_INGRESS_WS_MESSAGE_BYTES accomplishes
// nothing - the frame cap fires first.
const MAX_UPDATE_BUNDLE_BASE64_BYTES = 24 * 1024 * 1024;
const CRITICAL_ACK_TIMEOUT_MS = Object.freeze({
    heartbeat: 9000,
    ban: 9000,
    unban: 9000,
    getBans: 9000,
    getPolicy: 9000,
    // getUpdate is the one ACK that carries the entire obfuscated resource, up to
    // MAX_UPDATE_BUNDLE_BASE64_BYTES of it. Sized for the transfer, not for a round trip: on a
    // modest uplink a real bundle needs well over a minute, and a short deadline here fails the
    // boot preflight with "signed update preflight unavailable" for a download that was simply
    // still in flight. Boot-only and once per socket, so the long ceiling costs nothing.
    getUpdate: 120000,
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
    'player:kick',
    'player:message',
    'player:watchNatives',
    'screenshot:lease',
    'console:execute',
    'ingame:refresh',
    'license_watermark',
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
// Keys the Panel may or may not send yet. A resource is routinely newer or older than the control
// plane, so an additive key must be optional on this side or every server breaks the moment the
// Panel deploys it.
const ROLLING_RUNTIME_SETTING_KEYS = new Set([
    ...RUNTIME_SETTING_KEYS,
    'DisableBypassesForAdmins',
    'ClientLoaderBlacklist',
    // Staff switches, optional here for the reason stated above. Shipping them on the Panel first
    // took every server's protection gate down on 2026-08-30 with "control-plane protocol was
    // malformed": this allowlist rejects the whole auth response before Lua ever sees it, so an
    // unknown key is not a tolerated extra - it is a total auth failure for the entire fleet.
    'DevMode',
    'AutoUpdate',
    // Panel-managed gameplay-detection exemptions. Same reasoning again: the Panel omits it while
    // a license has no groups, but the moment somebody creates one it appears on every snapshot
    // for that license, and a resource that does not list it here fails auth outright.
    'BypassGroups',
    'TeleportDetectionThreshold',
    'WailsConnectionLogs',
    // Same reasoning again: no currently-installed resource recognizes these two key names at
    // all (they shipped after every fleet install), so the Panel omits them until a license
    // actually enables one - see toRuntimeLicenseSettings in @wails/types.
    'AntiSteamBan',
    'AntiNewDiscordAccount',
    // Opposite polarity: the Panel only ever sends `false`, and only to resources new enough to
    // list it here (BAN_HOLOGRAM_SETTING_MIN_VERSION in @wails/types).
    'BanHologram',
    // Off by default: the Panel only ever sends an explicit `true`, and only to resources new
    // enough to list it here (ANTI_ESP_SETTING_MIN_VERSION in @wails/types).
    'AntiESP',
    // Omitted while the list is empty, and only sent to resources new enough to list it here
    // (ALLOWED_COUNTRIES_SETTING_MIN_VERSION in @wails/types).
    'AllowedCountries',
    // Omitted while the list is empty, and only sent to resources new enough to list it here
    // (BLOCKED_IPS_SETTING_MIN_VERSION in @wails/types).
    'BlockedIPs',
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
        && (value.WailsConnectionLogs === undefined || typeof value.WailsConnectionLogs === 'boolean')
        && (value.TeleportDetectionThreshold === undefined
            || (Number.isSafeInteger(value.TeleportDetectionThreshold)
                && value.TeleportDetectionThreshold >= 1
                && value.TeleportDetectionThreshold <= 5))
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
        && (value.ClientLoaderBlacklist === undefined
            || (Array.isArray(value.ClientLoaderBlacklist)
                && value.ClientLoaderBlacklist.length <= 256
                && value.ClientLoaderBlacklist.every((entry) =>
                    typeof entry === 'string' && entry.length >= 1 && entry.length <= 128)))
        && (value.DisableBypassesForAdmins === undefined
            || typeof value.DisableBypassesForAdmins === 'boolean')
        && (value.AntiSteamBan === undefined || typeof value.AntiSteamBan === 'boolean')
        && (value.AntiNewDiscordAccount === undefined || typeof value.AntiNewDiscordAccount === 'boolean')
        && (value.BanHologram === undefined || typeof value.BanHologram === 'boolean')
        && (value.AntiESP === undefined || typeof value.AntiESP === 'boolean')
        && (value.AllowedCountries === undefined
            || (Array.isArray(value.AllowedCountries)
                && value.AllowedCountries.length <= 256
                && value.AllowedCountries.every((entry) =>
                    typeof entry === 'string' && /^[A-Z]{2}$/.test(entry))))
        && (value.BlockedIPs === undefined
            || (Array.isArray(value.BlockedIPs)
                && value.BlockedIPs.length <= 256
                && value.BlockedIPs.every((entry) =>
                    typeof entry === 'string'
                    && /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(entry))))
        // Bounds mirror the Panel's zod schema and the Lua validator. Absent is the normal case:
        // the Panel only sends this once a license actually has a group.
        && (value.BypassGroups === undefined
            || (Array.isArray(value.BypassGroups)
                && value.BypassGroups.length <= 32
                && value.BypassGroups.every((group) =>
                    isPlainObject(group)
                        && typeof group.name === 'string'
                        && group.name.length >= 1
                        && group.name.length <= 64
                        && typeof group.enabled === 'boolean'
                        && typeof group.allDetections === 'boolean'
                        && Array.isArray(group.identifiers)
                        && group.identifiers.length <= 512
                        && Array.isArray(group.aceObjects)
                        && group.aceObjects.length <= 16
                        && Array.isArray(group.detections)
                        && group.detections.length <= 128
                        && [...group.identifiers, ...group.aceObjects, ...group.detections].every(
                            (entry) => typeof entry === 'string'
                                && entry.length >= 1
                                && entry.length <= 128
                        ))));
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
        if (key === 'VehicleSpeedToleranceKmh') {
            return Number.isSafeInteger(entry) && entry >= -1 && entry <= 500;
        }
        if (key === 'FreeCamWhitelist') {
            return Array.isArray(entry) && entry.length <= 512
                && entry.every((name) => typeof name === 'string' && name.length <= 128
                    && /^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_]+$/.test(name));
        }
        if (key === 'LuaMenuWhitelist') {
            return Array.isArray(entry) && entry.length <= 512
                && entry.every((name) => typeof name === 'string' && name.length <= 128
                    && /^[a-zA-Z0-9_.:/-]+$/.test(name));
        }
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

// Resources up to 0.3.71 capped this at 128 and failed auth outright past it; the Panel keeps
// keys beyond that away from them (CONFIGURATION_KEYS_SINCE_WIDE_POLICY). The connected frame's
// byte limit is what actually bounds the payload.
const MAX_POLICY_CONFIGURATION_KEYS = 1024;

function validPolicySnapshot(value) {
    if (!isPlainObject(value)
        || !Number.isSafeInteger(value.policyRevision)
        || value.policyRevision < 1
        || value.policyRevision > 2147483647
        || typeof value.gameplayProofEnabled !== 'boolean'
        || !isPlainObject(value.configuration)
        || Object.keys(value.configuration).length > MAX_POLICY_CONFIGURATION_KEYS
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

// A legacy update session receives a connected frame without the protocol fields (ws.ts sends
// `{ type, serverName, ...snapshot }` for it). Validate what that frame does carry and nothing
// more; the session is update-only regardless of what it claims, because the resource is the side
// that decides that here.
function validLegacyConnectedMessage(value) {
    return isPlainObject(value)
        && value.type === 'connected'
        && typeof value.serverName === 'string'
        && value.serverName.length >= 1
        && value.serverName.length <= 100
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
        && hasOnlyKeys(value, new Set(['evidenceUrl', 'evidenceHash', 'screenshotReady']))
        && typeof value.evidenceUrl === 'string'
        && value.evidenceUrl.length >= 1
        && value.evidenceUrl.length <= 2048
        && /^https?:\/\/[^\s]+$/.test(value.evidenceUrl)
        && typeof value.evidenceHash === 'string'
        && /^[a-f0-9]{64}$/.test(value.evidenceHash)
        && value.screenshotReady === true;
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

// Same size-checked normalization as websocketMessageText, but returns raw bytes instead of
// forcing a UTF-8 decode — used for control-plane frames, whose ciphertext is not valid UTF-8 and
// would be corrupted by the string round-trip websocketMessageText performs.
function websocketMessageBuffer(data) {
    let buffer;
    if (typeof data === 'string') {
        buffer = Buffer.from(data, 'utf8');
    } else if (Buffer.isBuffer(data)) {
        buffer = data;
    } else if (data instanceof ArrayBuffer) {
        buffer = Buffer.from(data);
    } else if (ArrayBuffer.isView(data)) {
        buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    } else {
        return null;
    }
    return buffer.length <= MAX_INGRESS_WS_MESSAGE_BYTES ? buffer : null;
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
function internalEventName(baseName) { return baseName + ':' + internalEventCapability; }

// The ban hologram draws web/logo.png (client.lua), but the signed update bundle carries exactly the
// files in UPDATE_REQUIRED_FILES and no logo, so a server that updated itself never receives it and
// the engine draws a blue placeholder box instead. A 256px copy lives in this file (which does travel
// with every update) and is written to disk when the file is missing or empty. A logo that is there
// is never touched, a symlink or directory is never followed, and nothing here can fail the boot.
const HOLOGRAM_LOGO_PNG_BASE64 = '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';
const HOLOGRAM_LOGO_MIN_BYTES = 1024;

function ensureHologramLogoFile() {
    let temporary = null;
    try {
        if (!currentResourceName || typeof global.GetResourcePath !== 'function') return 'unavailable';
        const resourcePath = global.GetResourcePath(currentResourceName);
        if (typeof resourcePath !== 'string' || resourcePath.length < 1 || resourcePath.length > 2048
            || /[\0\r\n]/.test(resourcePath) || !nodePath.isAbsolute(resourcePath)) {
            return 'unavailable';
        }
        const root = nodeFs.realpathSync(resourcePath);
        const directory = nodePath.join(root, 'web');
        const directoryStat = nodeFs.lstatSync(directory);
        if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) return 'unsafe_directory';
        const target = nodePath.join(directory, 'logo.png');
        try {
            const existing = nodeFs.lstatSync(target);
            if (!existing.isFile() || existing.isSymbolicLink()) return 'unsafe_target';
            if (existing.size >= HOLOGRAM_LOGO_MIN_BYTES) return 'present';
        } catch (error) {
            if (!error || error.code !== 'ENOENT') return 'unreadable';
        }
        const png = Buffer.from(HOLOGRAM_LOGO_PNG_BASE64, 'base64');
        if (png.length < HOLOGRAM_LOGO_MIN_BYTES || png.readUInt32BE(0) !== 0x89504e47) return 'invalid_asset';
        temporary = nodePath.join(directory, '.logo.png.' + nodeCrypto.randomBytes(6).toString('hex') + '.tmp');
        nodeFs.writeFileSync(temporary, png, { flag: 'wx', mode: 0o644 });
        nodeFs.renameSync(temporary, target);
        temporary = null;
        return 'written';
    } catch (_) {
        return 'failed';
    } finally {
        if (temporary) {
            try { nodeFs.unlinkSync(temporary); } catch (_) {}
        }
    }
}
ensureHologramLogoFile();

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
// Per-player routing secret for the tokenized-event signature (server.lua pushRoutingSecret). The
// substitution seed is public by design; this value is the part a client cannot read from GlobalState.
registerPrivateExport('wailsRoutingSecret', () => nodeCrypto.randomBytes(16).toString('hex'));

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
        TriggerEvent(internalEventName('wails:internal:fatal'), internalEventCapability, 'node_runtime_fault');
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
let _execFile = null;
let _workerThreads = null;
try {
    _childProcess = require('node:child_process');
    _execSync = _childProcess.execSync;
    _execFileSync = _childProcess.execFileSync;
    _execFile = _childProcess.execFile;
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
// Coverage keeps one compact runtime-plan entry per discovered resource so a Wails-only restart
// can compare the desired manifests with FiveM's still-live metadata. Callsite records remain
// globally bounded by the installer; two MiB comfortably covers the 2048-resource input ceiling.
const SHARED_INSTALLER_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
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

// Resource interlock (AGENTS.md "Datei-Verriegelung"): the Wails files only run together. This file
// checks that every peer is on disk - at load and again every minute - and that server.lua keeps
// attaching. A violation stops the FXServer process; when that is impossible (exit stubbed or
// blocked) this file overwrites itself with junk so the copy cannot boot again. The peer list must
// match server.lua's interlockFiles (test-interlock.mjs).
const INTERLOCK_PEER_FILES = [
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'web/ui.html',
    'web/ui.js',
];
const INTERLOCK_SELF_FILE = 'stuff/server/ingress.js';
// Silence budget: server.lua pings every 8s once running. It only counts while this watchdog ticks
// on time. While FXServer starts the resources after "ensure Wails" neither the Lua nor the JS
// timers run, and on a large server that takes far longer than 90s; see the starved-tick check.
const INTERLOCK_MAX_SILENCE_MS = 90000;
const INTERLOCK_TICK_MS = 10000;
// A tick that arrives this late means the whole server was starved (resource start, a hitch), so the
// Lua ping could not run either. Such a tick restarts the silence budget and does not judge.
const INTERLOCK_STARVED_TICK_MS = 2 * INTERLOCK_TICK_MS;
const INTERLOCK_SWEEP_INTERVAL_MS = 60000;
// The self-updater rewrites these files in place (truncate, then write), so a miss has to survive
// a second look before it counts.
const INTERLOCK_RECHECK_DELAY_MS = 2000;
let interlockLastAttachAt = Date.now();
// Set by wailsReportIntegrity once the Panel has answered this boot's report; see the key-coupling
// note there. Player transport sessions and heartbeat keys are not issued before it.
let integrityVerifiedThisBoot = false;

// Tamper review 2026-10-23: observation only. server.lua reads these codes through wailsTamperObservations
// and writes them to the dev log; nothing below stops, blocks or bans.
const tamperObservations = new Set();
const INTEGRITY_OBSERVED_FILES = INTERLOCK_PEER_FILES.concat([INTERLOCK_SELF_FILE]);
const CLOCK_DIVERGENCE_MS = 15000;
const VERIFIED_DIGEST_SWEEP_EVERY = 5;
let integrityBootDigests = null;
let clockProbe = null;

function integrityDiskDigest(resourceRoot, relativePath) {
    try {
        const text = nodeFs.readFileSync(nodePath.join(resourceRoot, relativePath), 'utf8');
        if (Buffer.byteLength(text, 'utf8') > MAX_INTEGRITY_FILE_BYTES) return null;
        return nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex');
    } catch (_) {
        return null;
    }
}

function integrityDigestsDiffer(resourceRoot, digests) {
    for (const [relativePath, expected] of digests) {
        const actual = integrityDiskDigest(resourceRoot, relativePath);
        if (actual !== null && actual !== expected) return true;
    }
    return false;
}

function collectIntegrityDigests(payload) {
    const digests = new Map();
    const files = payload && Array.isArray(payload.files) ? payload.files : [];
    for (const entry of files) {
        if (entry && typeof entry.path === 'string' && typeof entry.sha256 === 'string'
            && /^[0-9a-f]{64}$/.test(entry.sha256) && INTEGRITY_OBSERVED_FILES.includes(entry.path)) {
            digests.set(entry.path, entry.sha256);
        }
    }
    return digests;
}

function observeDigestsAgainstDisk(digests, code) {
    if (!currentResourceName || typeof global.GetResourcePath !== 'function') return;
    if (digests === null || digests.size === 0 || tamperObservations.has(code)) return;
    const resourceRoot = global.GetResourcePath(currentResourceName);
    if (!integrityDigestsDiffer(resourceRoot, digests)) return;
    const recheck = setTimeout(() => {
        try {
            if (integrityDigestsDiffer(resourceRoot, digests)) tamperObservations.add(code);
        } catch (_) {}
    }, INTERLOCK_RECHECK_DELAY_MS);
    if (recheck && typeof recheck.unref === 'function') recheck.unref();
}

function observeReportedIntegrityDigests(payload) {
    observeDigestsAgainstDisk(collectIntegrityDigests(payload), 'I1');
}

function rememberVerifiedIntegrityDigests(payload) {
    if (integrityBootDigests !== null) return;
    const digests = collectIntegrityDigests(payload);
    if (digests.size > 0) integrityBootDigests = digests;
}

function observeVerifiedDigestDrift() {
    observeDigestsAgainstDisk(integrityBootDigests, 'I2');
}

function observeClockDivergence(wallNow) {
    const hr = process.hrtime();
    const monotonicNow = hr[0] * 1000 + hr[1] / 1e6;
    if (clockProbe !== null) {
        const drift = Math.abs((wallNow - clockProbe.wall) - (monotonicNow - clockProbe.monotonic));
        if (drift > CLOCK_DIVERGENCE_MS) tamperObservations.add('I3');
    }
    clockProbe = { wall: wallNow, monotonic: monotonicNow };
}

function interlockPeerMissing(resourceRoot) {
    return INTERLOCK_PEER_FILES.some((relativePath) => {
        try { return nodeFs.statSync(nodePath.join(resourceRoot, relativePath)).size === 0; } catch (_) { return true; }
    });
}

function interlockFail(code) {
    console.error(`[Wails] Fatal resource error ${code}: a Wails file is missing or not running. Reinstall Wails from the panel.`);
    try { if (typeof trustedProcessExit === 'function') trustedProcessExit(1); } catch (_) {}
    // Still running: exit is stubbed or blocked. Spit out junk in place of this file.
    try {
        const junk = [];
        for (let index = 0; index < 256; index += 1) {
            junk.push(`const v${nodeCrypto.randomBytes(4).toString('hex')} = (a) => a ^ 0x${nodeCrypto.randomBytes(3).toString('hex')};`);
        }
        junk.push('}}');
        nodeFs.writeFileSync(
            nodePath.join(global.GetResourcePath(currentResourceName), INTERLOCK_SELF_FILE),
            junk.join(String.fromCharCode(10)),
        );
    } catch (_) {}
    try { TriggerEvent(internalEventName('wails:internal:fatal'), internalEventCapability, 'interlock_violation'); } catch (_) {}
}

registerPrivateExport('wailsLuaAttach', () => { interlockLastAttachAt = Date.now(); });
registerPrivateExport('wailsInterlockFail', (code) => interlockFail(String(code).slice(0, 8)));
registerPrivateExport('wailsTamperObservations', () => Array.from(tamperObservations).sort().join(','));
if (currentResourceName && typeof global.GetResourcePath === 'function') {
    const resourceRoot = global.GetResourcePath(currentResourceName);
    if (interlockPeerMissing(resourceRoot)) {
        interlockFail('E2');
    } else {
        let lastSweepAt = Date.now();
        let lastTickAt = Date.now();
        let sweepCount = 0;
        const interlockTimer = setInterval(() => {
            const now = Date.now();
            try { observeClockDivergence(now); } catch (_) {}
            if (now - lastTickAt > INTERLOCK_STARVED_TICK_MS) interlockLastAttachAt = now;
            lastTickAt = now;
            if (now - interlockLastAttachAt > INTERLOCK_MAX_SILENCE_MS) {
                interlockFail('E4');
            } else if (now - lastSweepAt >= INTERLOCK_SWEEP_INTERVAL_MS) {
                lastSweepAt = now;
                if (interlockPeerMissing(resourceRoot)) {
                    setTimeout(() => { if (interlockPeerMissing(resourceRoot)) interlockFail('E5'); }, INTERLOCK_RECHECK_DELAY_MS);
                }
                sweepCount += 1;
                if (sweepCount % VERIFIED_DIGEST_SWEEP_EVERY === 0) {
                    try { observeVerifiedDigestDrift(); } catch (_) {}
                }
            }
        }, INTERLOCK_TICK_MS);
        if (interlockTimer && typeof interlockTimer.unref === 'function') interlockTimer.unref();
        // A stopped or restarted resource must not leave this watchdog behind: the next boot has
        // its own context and its own server.lua pings.
        if (typeof on === 'function') {
            on('onResourceStop', (stoppedResource) => {
                if (stoppedResource !== currentResourceName) return;
                try {
                    const invoker = typeof global.GetInvokingResource === 'function' ? global.GetInvokingResource() : null;
                    if (typeof invoker === 'string' && invoker !== '' && invoker !== currentResourceName
                        && typeof global.GetResourceState === 'function'
                        && global.GetResourceState(currentResourceName) === 'started') return;
                } catch (_) {}
                clearInterval(interlockTimer);
            });
        }
    }
}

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
    // Every reason shared.js can push, including started_before_wails: accepting only the first made
    // the whole installer result invalid, which locks the protection gate.
    const INSTALLER_WARNING_REASONS = new Set([
        'existing_clientloader_detected',
        'started_before_wails',
        'monitor_guard_unwritable',
        'stale_clientloader_state',
        'custom_loader_detected',
    ]);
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
            || !INSTALLER_WARNING_REASONS.has(entry.reason)) {
            return null;
        }
        result.clientLoader.warnings.push({ resource: entry.resource, reason: entry.reason });
    }
    if (!value.coverage || typeof value.coverage !== 'object' || Array.isArray(value.coverage)
        || value.coverage.version !== 1
        || typeof value.coverage.fingerprint !== 'string'
        || !/^[0-9a-f]{64}$/.test(value.coverage.fingerprint)
        || !value.coverage.totals || typeof value.coverage.totals !== 'object'
        || !Array.isArray(value.coverage.resources) || value.coverage.resources.length > 2048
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
            || typeof entry.clientLua !== 'boolean' || typeof entry.clientJs !== 'boolean'
            || typeof entry.serverLua !== 'boolean' || typeof entry.serverJs !== 'boolean'
            || typeof entry.trustedBootstrapIgnored !== 'boolean'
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
            clientLua: entry.clientLua,
            clientJs: entry.clientJs,
            serverLua: entry.serverLua,
            serverJs: entry.serverJs,
            trustedBootstrapIgnored: entry.trustedBootstrapIgnored,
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

registerPrivateExport('wailsRunSharedInstaller', (mode, ignoredResourcesJson, autoClientLoaderEnabled, clientLoaderBlacklistJson, requestId) => {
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
        if (typeof clientLoaderBlacklistJson !== 'string'
            || Buffer.byteLength(clientLoaderBlacklistJson, 'utf8') > 64 * 1024) {
            throw new Error('invalid_client_loader_blacklist');
        }
        const clientLoaderBlacklist = JSON.parse(clientLoaderBlacklistJson);
        if (!Array.isArray(clientLoaderBlacklist) || clientLoaderBlacklist.length > 256
            || clientLoaderBlacklist.some((value) => typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(value))) {
            throw new Error('invalid_client_loader_blacklist');
        }
        const inventory = {
            ...collectSharedInstallerInventory(ignoredResources),
            mode,
            autoClientLoader: mode === 'install' && autoClientLoaderEnabled,
            clientLoaderBlacklist,
            startedBeforeWails,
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

// Asynchronous on purpose: a synchronous tasklist blocked the FXServer main thread, on a busy
// Windows host for seconds, at boot and on every periodic rescan. Every path delivers exactly once.
const DEBUG_TOOL_SCAN_TIMEOUT_MS = 15000;
const DEBUG_TOOL_SCAN_MAX_BUFFER = 8 * 1024 * 1024;
function debugToolInTasklist(stdout) {
    const listing = String(stdout).toLowerCase();
    for (const proc of DEBUG_TOOL_PROCESSES) {
        if (listing.includes(proc)) return proc;
    }
    return null;
}

registerPrivateExport('wailsCheckDebugTools', (requestId) => {
    let delivered = false;
    const finish = (result) => {
        if (delivered) return;
        delivered = true;
        try { deliverResult(requestId, result); } catch (_) {}
    };
    if (process.platform !== 'win32') {
        finish({ ok: true, tool: null });
        return;
    }
    try {
        if (typeof _execFile !== 'function') throw new Error('execFile unavailable');
        _execFile('tasklist', [], {
            windowsHide: true,
            timeout: DEBUG_TOOL_SCAN_TIMEOUT_MS,
            maxBuffer: DEBUG_TOOL_SCAN_MAX_BUFFER,
        }, (error, stdout) => {
            if (error) {
                finish({ ok: false, error: 'tasklist_failed' });
                return;
            }
            try {
                finish({ ok: true, tool: debugToolInTasklist(stdout) });
            } catch (_) {
                finish({ ok: false, error: 'tasklist_failed' });
            }
        });
    } catch (_) {
        finish({ ok: false, error: 'tasklist_failed' });
    }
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
    'control_plane_required',
    'control_plane_exchange_invalid',
    'control_plane_unavailable'
]);

// Mirrors UPGRADE_REJECT_STATUS in the panel's ws-protocol.ts. A reason missing here is not an
// error - it falls back to the plain status text - but keep the two in step when adding one.
const UPGRADE_REJECT_ERROR_CODES = {
    concurrent_boot_active: 'previous_session_active',
    upgrade_rate_limited: 'rate_limited',
    no_license_for_ip: 'no_license_for_ip',
    license_banned: 'license_banned',
    license_expired: 'license_expired',
    missing_session_credential: 'session_rejected',
    session_token_rejected: 'session_rejected',
    session_binding_rejected: 'session_rejected',
    invalid_upgrade_target: 'session_rejected'
};

function codedAuthError(code, message, metadata = {}) {
    const error = new Error(message || code);
    error.errorCode = code;
    if (typeof metadata.callerIp === 'string') error.callerIp = metadata.callerIp;
    if (Number.isInteger(metadata.retryAfterMs)) error.retryAfterMs = metadata.retryAfterMs;
    return error;
}

// A dropped, stalled or reset auth request is a fault on the path to the license server - most
// often this server's own outbound connection - not the license server being down. Without an
// errorCode it lands in server.lua's generic branch and is reported as "license server is
// unavailable", which sends the operator hunting a fault on the wrong machine.
function transportAuthError(error) {
    if (error && typeof error.errorCode === 'string') return error;
    const cause = error && typeof error.code === 'string' && error.code ? error.code : '';
    return codedAuthError(
        'auth_network_error',
        'auth request failed: ' + (cause || (error && error.message) || 'network error')
    );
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
            rejectOnce(transportAuthError(err));
        });
        req.setTimeout(AUTH_REQUEST_TIMEOUT_MS, () => {
            // Carries its own code so the timeout is reported as what it is. destroy() surfaces it
            // through the error handler above, which passes a coded error straight through.
            req.destroy(codedAuthError('auth_request_timeout', 'auth request timed out'));
        });
        req.write(body);
        req.end();
    });
}

// =============================================================================
// Control-plane crypto (X25519 ECDH signed by Ed25519, AES-256-GCM) — mirrors
// Panel/apps/ingress-api/src/control-plane-crypto.ts byte-for-byte (same pattern already used for
// WAILS_UPDATE_PUBLIC_KEY/canonicalBundleBytes below: two independent implementations of the same
// deterministic encoding, not a shared module, because this file and the Panel are separate
// deployable artifacts). Threat model: TLS alone does not protect this handshake against an
// attacker who already controls the machine this resource runs on (a cracked/rented FXServer box
// with a rogue root CA installed, or an HTTPS-intercepting proxy) — that attacker can mint their
// own trusted certificate for ingress.wailsac.eu locally, and generic TLS trust has nothing left
// to check. This layer authenticates the real ingress server independently of the TLS/CA chain,
// the same way WAILS_UPDATE_PUBLIC_KEY already authenticates update bundles independently of it.
//
// Matches the private half in Panel/apps/ingress-api/.env (gitignored, local-dev only — see
// .env.production.example's CONTROL_PLANE_SIGNING_PRIVATE_KEY comment for how it was generated).
// The production ingress-api instance needs its own copy of that same private key in its own
// secret store before it can speak this protocol; this file only ever carries the public half.
// =============================================================================
const CONTROL_PLANE_SIGNING_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEArhWbYM2qJv0ftiBa/06qFgO6YBs5jqFJ9zp0YDKqaLA=
-----END PUBLIC KEY-----`;
const CONTROL_PLANE_ENVELOPE_VERSION = 1;
const CONTROL_PLANE_WS_FRAME_FORMAT_VERSION = 1;
const CONTROL_PLANE_KEY_BYTES = 32;
const CONTROL_PLANE_NONCE_BYTES = 12;
const CONTROL_PLANE_NONCE_PREFIX_BYTES = 4;
const CONTROL_PLANE_AUTH_TAG_BYTES = 16;
// Matches control-plane-crypto.ts's MAX_HTTP_CIPHERTEXT_BYTES exactly; the real auth payload is a
// few hundred bytes, this is just the shared upper bound both sides validate against.
const CONTROL_PLANE_MAX_HTTP_CIPHERTEXT_BYTES = 8 * 1024 + CONTROL_PLANE_AUTH_TAG_BYTES;

function controlPlaneDeriveKey(masterKey, purpose, byteLength) {
    // node:crypto's hkdfSync returns a plain ArrayBuffer, not a Buffer — callers rely on Buffer
    // methods (.fill(0) to wipe it, .copy() to build nonces), so wrap it immediately.
    return Buffer.from(nodeCrypto.hkdfSync(
        'sha256',
        masterKey,
        Buffer.alloc(0),
        Buffer.from('wails-control-plane-v1:' + purpose, 'utf8'),
        byteLength || CONTROL_PLANE_KEY_BYTES
    ));
}

function controlPlaneExportPublicKey(key) {
    const der = key.export({ format: 'der', type: 'spki' });
    if (!Buffer.isBuffer(der) || der.length !== 44) throw new Error('invalid_x25519_public_key');
    return der.toString('base64');
}

function controlPlaneCanonicalKeyExchangeBytes(fields) {
    return Buffer.from(JSON.stringify({
        purpose: 'wails-control-plane-key-exchange-v1',
        version: fields.version,
        protocolVersion: fields.protocolVersion,
        exchangeId: fields.exchangeId,
        requestId: fields.requestId,
        clientPublicKey: fields.clientPublicKey,
        serverPublicKey: fields.serverPublicKey,
        salt: fields.salt,
        expiresInSeconds: fields.expiresInSeconds
    }), 'utf8');
}

function exactBase64Bytes(value, exactBytes) {
    const decoded = canonicalBase64Bytes(value, exactBytes, false);
    return decoded && decoded.length === exactBytes ? decoded : null;
}

function validControlPlaneKeyExchangeResponse(value, expectedProtocolVersion, expectedRequestId, expectedClientPublicKey) {
    return hasOnlyKeys(value, new Set([
        'version', 'protocolVersion', 'exchangeId', 'requestId',
        'clientPublicKey', 'serverPublicKey', 'salt', 'expiresInSeconds', 'signature'
    ]))
        && value.version === CONTROL_PLANE_ENVELOPE_VERSION
        && value.protocolVersion === expectedProtocolVersion
        && typeof value.exchangeId === 'string'
        && /^[a-f0-9]{48}$/.test(value.exchangeId)
        && value.requestId === expectedRequestId
        && value.clientPublicKey === expectedClientPublicKey
        && Boolean(exactBase64Bytes(value.serverPublicKey, 44))
        && Boolean(exactBase64Bytes(value.salt, 32))
        && Number.isSafeInteger(value.expiresInSeconds)
        && value.expiresInSeconds >= 1
        && value.expiresInSeconds <= 120
        && Boolean(exactBase64Bytes(value.signature, 64));
}

// One key exchange per connection attempt: generates an ephemeral X25519 keypair, posts it to
// /auth/challenge, verifies the server's Ed25519 signature over the response transcript (proving
// the response came from the holder of CONTROL_PLANE_SIGNING_PUBLIC_KEY's private half, not
// whoever is currently sitting on the TLS connection), then derives the shared master key via
// ECDH + HKDF — the exact mirror of createControlPlaneKeyExchange server-side.
// Split out from performControlPlaneKeyExchange below so the crypto-sensitive part (signature
// verification + ECDH + HKDF) is directly unit-testable against a simulated server response,
// without needing a live network round trip through the hardcoded ingressUrl.
function verifyControlPlaneKeyExchangeResponse(clientKeyPair, protocolVersion, requestId, clientPublicKey, body) {
    if (!validControlPlaneKeyExchangeResponse(body, protocolVersion, requestId, clientPublicKey)) {
        throw codedAuthError('auth_protocol_malformed', 'key exchange response was malformed');
    }
    const fields = {
        version: body.version,
        protocolVersion: body.protocolVersion,
        exchangeId: body.exchangeId,
        requestId: body.requestId,
        clientPublicKey: body.clientPublicKey,
        serverPublicKey: body.serverPublicKey,
        salt: body.salt,
        expiresInSeconds: body.expiresInSeconds
    };
    const canonical = controlPlaneCanonicalKeyExchangeBytes(fields);
    const signatureBytes = Buffer.from(body.signature, 'base64');
    let signatureValid = false;
    try {
        signatureValid = nodeCrypto.verify(null, canonical, CONTROL_PLANE_SIGNING_PUBLIC_KEY, signatureBytes);
    } catch (_) {
        signatureValid = false;
    }
    if (!signatureValid) {
        throw codedAuthError('control_plane_exchange_invalid', 'key exchange signature did not verify');
    }
    let serverPublicKey;
    try {
        serverPublicKey = nodeCrypto.createPublicKey({
            key: Buffer.from(fields.serverPublicKey, 'base64'),
            format: 'der',
            type: 'spki'
        });
    } catch (_) {
        throw codedAuthError('control_plane_exchange_invalid', 'server key was malformed');
    }
    if (serverPublicKey.asymmetricKeyType !== 'x25519') {
        throw codedAuthError('control_plane_exchange_invalid', 'server key was not x25519');
    }
    const sharedSecret = nodeCrypto.diffieHellman({ privateKey: clientKeyPair.privateKey, publicKey: serverPublicKey });
    const salt = nodeCrypto.createHash('sha256').update(canonical).digest();
    const masterKey = Buffer.from(nodeCrypto.hkdfSync(
        'sha256',
        sharedSecret,
        salt,
        Buffer.from('wails-control-plane-master-v1', 'utf8'),
        CONTROL_PLANE_KEY_BYTES
    ));
    sharedSecret.fill(0);
    return { exchangeId: fields.exchangeId, masterKey };
}

async function performControlPlaneKeyExchange(protocolVersion) {
    let clientKeyPair;
    try {
        clientKeyPair = nodeCrypto.generateKeyPairSync('x25519');
    } catch (err) {
        throw codedAuthError('control_plane_unavailable', 'failed to generate x25519 keypair: ' + (err && err.message));
    }
    const requestId = nodeCrypto.randomBytes(16).toString('hex');
    const clientPublicKey = controlPlaneExportPublicKey(clientKeyPair.publicKey);
    const response = await postAuthJson('/auth/challenge', {
        version: CONTROL_PLANE_ENVELOPE_VERSION,
        protocolVersion,
        requestId,
        clientPublicKey
    });
    return verifyControlPlaneKeyExchangeResponse(clientKeyPair, protocolVersion, requestId, clientPublicKey, response.body);
}

function controlPlaneHttpAad(direction, exchangeId) {
    return Buffer.from(JSON.stringify({
        purpose: 'wails-control-plane-http-v1',
        direction,
        exchangeId
    }), 'utf8');
}

function controlPlaneEncryptAuthRequest(masterKey, exchangeId, body) {
    const key = controlPlaneDeriveKey(masterKey, 'http:request', CONTROL_PLANE_KEY_BYTES);
    const nonce = nodeCrypto.randomBytes(CONTROL_PLANE_NONCE_BYTES);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: CONTROL_PLANE_AUTH_TAG_BYTES });
    cipher.setAAD(controlPlaneHttpAad('request', exchangeId));
    const plaintext = Buffer.from(JSON.stringify(body), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    key.fill(0);
    return {
        version: CONTROL_PLANE_ENVELOPE_VERSION,
        exchangeId,
        nonce: nonce.toString('base64'),
        ciphertext: ciphertext.toString('base64')
    };
}

// Decrypts the /auth response envelope. The real status travels INSIDE the ciphertext as
// {status, body} — every response to an encrypted request arrives as one outer HTTP 200 (see
// ingress-api's handleEncryptedAuth), so there is nothing to bind a status into the AAD with
// before decrypting; see control-plane-crypto.ts's sealControlPlaneAuthResponse for the reasoning.
function controlPlaneDecryptAuthResponse(masterKey, exchangeId, envelope) {
    if (!hasOnlyKeys(envelope, new Set(['version', 'exchangeId', 'nonce', 'ciphertext']))
        || envelope.version !== CONTROL_PLANE_ENVELOPE_VERSION
        || envelope.exchangeId !== exchangeId) {
        throw codedAuthError('auth_protocol_malformed', 'auth response envelope was malformed');
    }
    const nonce = exactBase64Bytes(envelope.nonce, CONTROL_PLANE_NONCE_BYTES);
    const combined = canonicalBase64Bytes(envelope.ciphertext, CONTROL_PLANE_MAX_HTTP_CIPHERTEXT_BYTES, true);
    if (!nonce || !combined || combined.length <= CONTROL_PLANE_AUTH_TAG_BYTES) {
        throw codedAuthError('auth_protocol_malformed', 'auth response envelope had an invalid field');
    }
    const key = controlPlaneDeriveKey(masterKey, 'http:response', CONTROL_PLANE_KEY_BYTES);
    try {
        const ciphertext = combined.subarray(0, combined.length - CONTROL_PLANE_AUTH_TAG_BYTES);
        const tag = combined.subarray(combined.length - CONTROL_PLANE_AUTH_TAG_BYTES);
        const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: CONTROL_PLANE_AUTH_TAG_BYTES });
        decipher.setAAD(controlPlaneHttpAad('response', exchangeId));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const decoded = JSON.parse(plaintext.toString('utf8'));
        if (!isPlainObject(decoded) || !Number.isSafeInteger(decoded.status)) {
            throw new Error('control_plane_response_shape_invalid');
        }
        return decoded;
    } catch (_) {
        throw codedAuthError('control_plane_exchange_invalid', 'auth response failed to decrypt');
    } finally {
        key.fill(0);
    }
}

function controlPlaneSequenceNonce(prefix, sequence) {
    const nonce = Buffer.alloc(CONTROL_PLANE_NONCE_BYTES);
    prefix.copy(nonce, 0);
    nonce.writeBigUInt64BE(BigInt(sequence), CONTROL_PLANE_NONCE_PREFIX_BYTES);
    return nonce;
}

function controlPlaneWsAad(direction, sequence) {
    return Buffer.from(JSON.stringify({
        purpose: 'wails-control-plane-websocket-v1',
        direction,
        sequence
    }), 'utf8');
}

// Derives the four directional WebSocket keys from the same master key the HTTP exchange used —
// pure function, no network I/O, the exact mirror of deriveControlPlaneSessionKeys server-side.
// Client encrypts outbound with c2sKey/c2sNoncePrefix, decrypts inbound with s2cKey/s2cNoncePrefix
// — the reverse of ws.ts, which encrypts s2c and decrypts c2s.
function controlPlaneDeriveWebSocketState(masterKey) {
    return {
        c2sKey: controlPlaneDeriveKey(masterKey, 'ws:c2s', CONTROL_PLANE_KEY_BYTES),
        s2cKey: controlPlaneDeriveKey(masterKey, 'ws:s2c', CONTROL_PLANE_KEY_BYTES),
        c2sNoncePrefix: controlPlaneDeriveKey(masterKey, 'ws:c2s:nonce', CONTROL_PLANE_NONCE_PREFIX_BYTES),
        s2cNoncePrefix: controlPlaneDeriveKey(masterKey, 'ws:s2c:nonce', CONTROL_PLANE_NONCE_PREFIX_BYTES),
        sendSequence: 0,
        receiveSequence: 0
    };
}

// Wire format: one format-version byte, then ciphertext||tag — raw binary, not base64-in-JSON.
// The largest message on this channel is the signed update bundle (tens of MiB); base64's 4/3
// expansion alone would push that past this resource's own receive ceiling
// (MAX_INGRESS_WS_MESSAGE_BYTES). The sequence number is never transmitted: both sides derive it
// from their own running counter, so there is nothing on the wire for a tamperer to lie about — a
// wrong counter on either side simply fails to decrypt, it can never desync onto a still-valid
// frame.
function controlPlaneSealFrame(state, plaintext) {
    const bytes = Buffer.from(plaintext, 'utf8');
    const sequence = state.sendSequence;
    const cipher = nodeCrypto.createCipheriv(
        'aes-256-gcm',
        state.c2sKey,
        controlPlaneSequenceNonce(state.c2sNoncePrefix, sequence),
        { authTagLength: CONTROL_PLANE_AUTH_TAG_BYTES }
    );
    cipher.setAAD(controlPlaneWsAad('c2s', sequence));
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
    state.sendSequence += 1;
    return Buffer.concat([Buffer.from([CONTROL_PLANE_WS_FRAME_FORMAT_VERSION]), ciphertext]);
}

// Returns the decrypted plaintext string, or null on any decrypt/format failure (wrong sequence,
// tampered ciphertext, wrong frame-version byte). Callers must treat null exactly like a malformed
// legacy message — close/reconnect — never blindly retry the same frame.
function controlPlaneOpenFrame(state, raw) {
    if (!Buffer.isBuffer(raw)
        || raw.length < 1 + CONTROL_PLANE_AUTH_TAG_BYTES
        || raw[0] !== CONTROL_PLANE_WS_FRAME_FORMAT_VERSION) {
        return null;
    }
    const combined = raw.subarray(1);
    const ciphertext = combined.subarray(0, combined.length - CONTROL_PLANE_AUTH_TAG_BYTES);
    const tag = combined.subarray(combined.length - CONTROL_PLANE_AUTH_TAG_BYTES);
    const sequence = state.receiveSequence;
    try {
        const decipher = nodeCrypto.createDecipheriv(
            'aes-256-gcm',
            state.s2cKey,
            controlPlaneSequenceNonce(state.s2cNoncePrefix, sequence),
            { authTagLength: CONTROL_PLANE_AUTH_TAG_BYTES }
        );
        decipher.setAAD(controlPlaneWsAad('s2c', sequence));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        state.receiveSequence += 1;
        return plaintext.toString('utf8');
    } catch (_) {
        return null;
    }
}

async function authRequest(version) {
    const rawServerName = String(GetConvar('sv_hostname', '') || '').trim().slice(0, 100);
    const exchange = await performControlPlaneKeyExchange(AUTH_PROTOCOL_VERSION);
    const requestEnvelope = controlPlaneEncryptAuthRequest(exchange.masterKey, exchange.exchangeId, {
        version,
        protocolVersion: AUTH_PROTOCOL_VERSION,
        policySchemaVersion: POLICY_SCHEMA_VERSION,
        bootId: resourceBootId,
        ...(rawServerName ? { serverName: rawServerName } : {})
    });
    const response = await postAuthJson('/auth', requestEnvelope);
    const decrypted = controlPlaneDecryptAuthResponse(exchange.masterKey, exchange.exchangeId, response.body);
    if (decrypted.status < 200 || decrypted.status >= 300) {
        const decryptedBody = decrypted.body;
        const suppliedCode = isPlainObject(decryptedBody) && typeof decryptedBody.error === 'string'
            ? decryptedBody.error
            : '';
        const callerIp = isPlainObject(decryptedBody)
            && typeof decryptedBody.callerIp === 'string'
            && decryptedBody.callerIp.length <= 64
            ? decryptedBody.callerIp
            : undefined;
        throw codedAuthError(
            AUTH_ERROR_CODES.has(suppliedCode) ? suppliedCode : `auth_http_${decrypted.status}`,
            `auth failed: ${suppliedCode || decrypted.status}`,
            { callerIp }
        );
    }
    if (!validAuthResponse(decrypted.body)) {
        throw codedAuthError('auth_protocol_malformed', 'auth response was malformed');
    }
    selectCachedEvidenceUploadProtocol(response.headers);
    return {
        ...decrypted.body,
        controlPlaneWebSocketState: controlPlaneDeriveWebSocketState(exchange.masterKey)
    };
}

// The control plane answers a legacy body with an update-only session. Everything except the token
// and the version it offers is deliberately ignored: this response comes from a Panel that is by
// definition newer than this resource, so unknown fields are expected rather than suspicious. It
// grants no trust either - the bundle it leads to is verified by signature exactly as always.
function validLegacyAuthResponse(value) {
    return isPlainObject(value)
        && typeof value.sessionToken === 'string'
        && /^[0-9a-f]{64}$/.test(value.sessionToken)
        && typeof value.latestVersion === 'string'
        && value.latestVersion.length >= 1
        && value.latestVersion.length <= 64;
}

async function legacyUpdateAuthRequest(version) {
    const rawServerName = String(GetConvar('sv_hostname', '') || '').trim().slice(0, 100);
    // Strict legacy shape: version and an optional server name, nothing else. Sending the modern
    // fields is what makes the control plane answer with the protocol error we are recovering from.
    const response = await postAuthJson('/auth', {
        version,
        ...(rawServerName ? { serverName: rawServerName } : {})
    });
    if (!validLegacyAuthResponse(response.body)) {
        throw codedAuthError('auth_protocol_malformed', 'legacy update auth response was malformed');
    }
    return response.body;
}
function send(type, payload) {
    return new Promise((resolve, reject) => {
        const targetSocket = socket;
        // Snapshotted together with targetSocket, not read again later — controlPlaneState is
        // only ever reassigned in lockstep with `socket` (see its declaration comment above).
        const targetControlPlane = controlPlaneState;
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
            targetSocket.send(targetControlPlane ? controlPlaneSealFrame(targetControlPlane, serialized) : serialized);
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
// Keep multiple old-protocol chunks in flight so a 4 MiB replay pays disk throughput plus roughly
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

// Derived, never written out: this bound was a hardcoded 24000 mirroring an older chunk size, and
// it silently outlived two resizes of MAX_EVIDENCE_CHUNK_BYTES. A chunk that cleared the transport
// then died here as "local spool chunk failed", which reads like disk trouble rather than an
// arithmetic mismatch four layers deep.
const MAX_EVIDENCE_CHUNK_BASE64_BYTES = Math.ceil(MAX_EVIDENCE_CHUNK_BYTES / 3) * 4;

function decodeEvidenceChunk(value) {
    if (typeof value !== 'string'
        || value.length < 1
        || value.length > MAX_EVIDENCE_CHUNK_BASE64_BYTES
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

// A player can close FiveM while the server-owned five-second window is still streaming. The ban
// itself is already durable at that point; preserve every complete recorder chunk that reached the
// local spool instead of deleting the partial clip with the transport session. This function is
// intentionally synchronous so playerDropped can cross the local durability boundary before
// destroySession() closes the evidence window. The remote upload remains reconnect-safe and is
// performed later by the normal durable-ban replay worker.
function completedLocalEvidenceResult(captureId) {
    let paths;
    try {
        paths = evidencePaths(captureId);
        const manifest = JSON.parse(nodeFs.readFileSync(paths.manifest, 'utf8'));
        const clip = nodeFs.readFileSync(paths.clip);
        const clipSha256 = nodeCrypto.createHash('sha256').update(clip).digest('hex');
        const evidenceHash = nodeCrypto.createHash('sha256')
            .update('wails-evidence-v1\0')
            .update(clip)
            .digest('hex');
        const valid = validLocalEvidenceManifest(manifest, captureId)
            && manifest.videoBytes === clip.length
            && manifest.clipSha256 === clipSha256
            && manifest.evidenceHash === evidenceHash;
        clip.fill(0);
        if (!valid) return null;
        return {
            captureId,
            cached: true,
            partial: manifest.partial === true,
            videoBytes: manifest.videoBytes,
            evidenceHash,
        };
    } catch (_) {
        return null;
    }
}

function evidenceFinalizePartial(captureId) {
    pruneLocalEvidenceCaptures();
    if (!validEvidenceCaptureId(captureId)) return null;
    const capture = localEvidenceCaptures.get(captureId);
    if (!capture) return completedLocalEvidenceResult(captureId);
    if (capture.fd === null || capture.bytes < 1 || capture.nextChunk < 1) return null;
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
            partial: true,
            ...capture.metadata,
            completedAt: new Date().toISOString(),
            videoBytes: capture.bytes,
            totalChunks: capture.nextChunk,
            clipSha256,
            evidenceHash,
        };
        if (!writeVerifiedJson(capture.paths.manifest, manifest)) {
            throw evidenceError(
                'evidence_partial_manifest_write_failed',
                'local_evidence_write_failed'
            );
        }
        localEvidenceCaptures.delete(captureId);
        return {
            captureId,
            cached: true,
            partial: true,
            videoBytes: capture.bytes,
            evidenceHash,
        };
    } catch (error) {
        localEvidenceCaptures.delete(captureId);
        closeLocalEvidenceCapture(capture);
        removeLocalEvidenceDirectory(capture.paths);
        log('local partial evidence finalize failed:', error && error.message || error);
        return null;
    }
}

function validLocalEvidenceManifest(value, captureId) {
    return isPlainObject(value)
        && value.version === 1
        && value.complete === true
        && (value.partial === undefined || typeof value.partial === 'boolean')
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
        controlPlaneState = null;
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
    controlPlaneState = null;
    rejectAllPending('socket_closed');
    try {
        targetSocket.close(1011, String(reason || 'socket_fault').slice(0, 100));
    } catch (_) {
        try { targetSocket.terminate(); } catch (_) {}
    }
    return true;
}

// mode 'legacy-update' is the self-heal path: same socket, different auth request, and the session
// is only ever used to fetch a signed bundle.
function connect(version, mode) {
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

    const legacyUpdate = mode === 'legacy-update';
    const operation = (legacyUpdate ? legacyUpdateAuthRequest(version) : authRequest(version)).then((auth) => {
        if (activeConnectAttempt !== attempt) throw new Error('connect_attempt_superseded');
        log('auth ok, session token acquired, opening websocket', `${wsUrl}/ws`);
        // Ready before the socket even opens: the server's very first frame (`connected`) is
        // already sealed at WS sequence 0, so the keys must exist before onFirstMessage runs.
        // null for a legacy-update connection, which never runs the key exchange at all.
        const controlPlaneWsState = auth.controlPlaneWebSocketState || null;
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
            // A refused upgrade used to reach us as the bare string "Unexpected server response:
            // 502", indistinguishable from the license server being down, because ingress-api
            // destroyed the socket without answering and Caddy/Cloudflare synthesized the 502.
            // It now answers with a real status plus a machine-readable reason; read it so the
            // operator gets told what actually happened. Attaching this listener also means `ws`
            // stops emitting its generic 'error' for this case - aborting the request is ours now.
            if (typeof ws.on === 'function') {
                ws.on('unexpected-response', (req, res) => {
                    let body = '';
                    let settledResponse = false;
                    const finish = () => {
                        if (settledResponse) return;
                        settledResponse = true;
                        try { res.destroy(); } catch (_) {}
                        try { req.destroy(); } catch (_) {}
                        const status = Number(res.statusCode) || 0;
                        let reason = res.headers && res.headers['x-wails-upgrade-rejected'];
                        if (typeof reason !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(reason)) {
                            reason = null;
                            try {
                                const parsed = JSON.parse(body);
                                if (parsed
                                    && typeof parsed.error === 'string'
                                    && /^[a-z0-9_-]{1,64}$/i.test(parsed.error)) {
                                    reason = parsed.error;
                                }
                            } catch (_) {}
                        }
                        const retryAfterMs = retryAfterMilliseconds(res.headers);
                        const metadata = Number.isInteger(retryAfterMs) ? { retryAfterMs } : {};
                        const mapped = UPGRADE_REJECT_ERROR_CODES[reason];
                        if (mapped) {
                            reject(codedAuthError(
                                mapped,
                                'websocket upgrade refused: ' + reason,
                                metadata
                            ));
                            return;
                        }
                        reject(new Error('Unexpected server response: ' + status));
                    };
                    res.on('data', (chunk) => {
                        if (body.length >= 512) return;
                        body += chunk.toString('utf8');
                    });
                    res.on('end', finish);
                    res.on('error', finish);
                    res.on('aborted', finish);
                });
            }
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
                let rawMessage;
                if (controlPlaneWsState) {
                    const buffer = websocketMessageBuffer(event.data);
                    rawMessage = buffer === null ? null : controlPlaneOpenFrame(controlPlaneWsState, buffer);
                } else {
                    rawMessage = websocketMessageText(event.data);
                }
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
                const connectedOk = legacyUpdate
                    ? validLegacyConnectedMessage(message)
                    : validConnectedMessage(message);
                if (!connectedOk) {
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
                    // The legacy frame carries neither: this side already knows what it asked for,
                    // and the session is update-only by construction.
                    protocolVersion: legacyUpdate ? AUTH_PROTOCOL_VERSION : message.protocolVersion,
                    policySchemaVersion: legacyUpdate ? POLICY_SCHEMA_VERSION : message.policySchemaVersion,
                    sessionMode: legacyUpdate ? 'update_only' : message.sessionMode,
                    policyRevision: message.policyRevision,
                    configuration: message.configuration,
                    runtimeSettings: message.runtimeSettings,
                    gameplayProofEnabled: message.gameplayProofEnabled,
                    legacyDetectionPolicy: message.legacyDetectionPolicy
                };
                socket = ws;
                lastCloseWasPanelUpdate = false;
                controlPlaneState = controlPlaneWsState;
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
                let rawMessage;
                if (controlPlaneWsState) {
                    const buffer = websocketMessageBuffer(event.data);
                    rawMessage = buffer === null ? null : controlPlaneOpenFrame(controlPlaneWsState, buffer);
                } else {
                    rawMessage = websocketMessageText(event.data);
                }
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
                    if (message.type === 'ingame:refresh') ingameSupportedSocket = ws;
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
                    TriggerEvent(internalEventName('wails:push:' + message.type), internalEventCapability, serialized);
                }
            });

            ws.addEventListener('close', (event) => {
                log('websocket: closed', event && event.code, event && event.reason);
                // A deliberately closed stale socket must never clear a newer connection that
                // completed while its close event was still queued.
                if (activeConnectAttempt === attempt) activeConnectAttempt = null;
                if (ingameSupportedSocket === ws) ingameSupportedSocket = null;
                if (socket === ws) {
                    lastCloseWasPanelUpdate = !!event && event.code === 1012;
                    socket = null;
                    sessionInfo = null;
                    controlPlaneState = null;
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
    TriggerEvent(internalEventName('wails:internal:result'), internalEventCapability, requestId, JSON.stringify(result));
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
registerPrivateExport(
    'wailsConnectLegacyUpdate',
    (version, requestId) => deliver(requestId, connect(version, 'legacy-update'))
);
registerPrivateExport('wailsIsConnected', () => socket !== null && socket.readyState === 1);
registerPrivateExport('wailsLastCloseWasPanelUpdate', () => socket === null && lastCloseWasPanelUpdate);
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
        TriggerEvent(internalEventName('wails:push:' + message.type), internalEventCapability, serialized);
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
    controlPlaneState = null;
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
registerPrivateExport('wailsSendPlayerScreenshot', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('playerScreenshot', JSON.parse(payloadJson)), 10000, 'playerScreenshot'))
);
registerPrivateExport('wailsEvidenceStart', (payloadJson) => evidenceStart(JSON.parse(payloadJson)));
registerPrivateExport('wailsEvidenceChunk', (payloadJson) => evidenceChunk(JSON.parse(payloadJson)));
registerPrivateExport('wailsCreateEvidenceCaptureId', (playerId, timerValue) =>
    createEvidenceCaptureId(Number(playerId), Number(timerValue))
);
registerPrivateExport('wailsEvidenceFinalize', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(evidenceFinalize(JSON.parse(payloadJson)), 15000, 'evidenceFinalize'))
);
registerPrivateExport('wailsEvidenceFinalizePartial', (captureId) => {
    const result = evidenceFinalizePartial(captureId);
    return result ? JSON.stringify(result) : null;
});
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
// The Panel still sends the full list every time (its getBans contract is unchanged, so every Panel
// and every older resource keeps working). What changes is only the hop to Lua: the digest covers
// the exact JSON server.lua would decode, in the Panel's order, so an equal digest means server.lua
// would validate byte-identical data into an identical set. It then reuses the set it already
// validated instead of decoding and walking every ban again. knownDigest is whatever server.lua
// last published; anything else than a 64-hex string means "send the full list".
const BAN_SNAPSHOT_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
function conditionalBanSnapshot(result, knownDigest) {
    if (!result || result.ok !== true || !Array.isArray(result.data)) return result;
    const banDigest = nodeCrypto.createHash('sha256').update(JSON.stringify(result.data)).digest('hex');
    if (typeof knownDigest === 'string'
        && BAN_SNAPSHOT_DIGEST_PATTERN.test(knownDigest)
        && knownDigest === banDigest) {
        return { ok: true, unchanged: true, banDigest };
    }
    return { ok: true, data: result.data, banDigest };
}
registerPrivateExport('wailsFetchBans', (knownDigest, requestId) =>
    safe(withTimeout(send('getBans'), 10000, 'getBans'))
        .then((result) => deliverResult(requestId, conditionalBanSnapshot(result, knownDigest)))
);
registerPrivateExport('wailsGetPolicy', (requestId) =>
    deliver(requestId, withTimeout(send('getPolicy'), 10000, 'getPolicy'))
);
// AntiSteamBan: the Steam Web API key lives in ingress-api's environment, never in this
// distributed resource, so the check round-trips through the same authenticated session as
// everything else here instead of calling Steam directly from Lua.
registerPrivateExport('wailsCheckSteamBan', (steamId64, requestId) =>
    deliver(requestId, withTimeout(send('checkSteamBan', { steamId64 }), 4000, 'checkSteamBan'))
);
// In-game admin panel reads. Refused locally until the Panel proved support on this socket, so a
// rollback to an older ingress-api can never be handed a message type it answers by closing.
registerPrivateExport('wailsIngameQuery', (queryJson, requestId) => {
    let query = null;
    try { query = JSON.parse(String(queryJson)); } catch (_) {}
    if (!isPlainObject(query) || typeof query.kind !== 'string') {
        deliverResult(requestId, { ok: false, error: 'invalid_query' });
        return;
    }
    if (!socket || ingameSupportedSocket !== socket) {
        deliverResult(requestId, { ok: false, error: 'ingame_unsupported' });
        return;
    }
    deliver(requestId, withTimeout(send('ingameQuery', query), 8000, 'ingameQuery'));
});
registerPrivateExport('wailsIngameSupported', () => socket !== null && ingameSupportedSocket === socket);
// Allowed countries: the GeoIP database lives in ingress-api, not in this distributed resource, so
// the connecting address round-trips through the same authenticated session. Only reached while
// the license has a non-empty country list; server.lua lets the player in on any doubt.
registerPrivateExport('wailsLookupCountry', (ip, requestId) =>
    deliver(requestId, withTimeout(send('lookupCountry', { ip }), 3000, 'lookupCountry'))
);
// Ban-screen evidence screenshot, fetched on demand only when a banned identity actually tries to
// reconnect (see server.lua's ban-check loop) - never bulk-fetched with the ban list itself.
registerPrivateExport('wailsGetBanEvidence', (banId, requestId) =>
    deliver(requestId, withTimeout(send('getBanEvidence', { banId }), 4000, 'getBanEvidence'))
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
// Callsite attestation: when did a resource file change on disk (seconds), so server.lua never judges a file
// that was edited after its resource started (clients still run the old bytes). -1 when it cannot tell.
registerPrivateExport('wailsFileModifiedAt', (resource, relativePath) => {
    try {
        if (typeof resource !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(resource)
            || typeof relativePath !== 'string' || relativePath.length < 1 || relativePath.length > 256
            || relativePath.includes('..') || relativePath.includes('\0') || /^[\\/]/.test(relativePath)) {
            return -1;
        }
        const root = global.GetResourcePath(resource);
        if (typeof root !== 'string' || root.length < 1) return -1;
        const base = nodePath.resolve(root);
        const target = nodePath.resolve(base, relativePath);
        if (target !== base && !target.startsWith(base + nodePath.sep)) return -1;
        const stat = nodeFs.statSync(target);
        return stat.isFile() ? Math.floor(stat.mtimeMs / 1000) : -1;
    } catch (_) {
        return -1;
    }
});

registerPrivateExport('wailsHashIntegrityContent', (content) => {
    if (typeof content !== 'string'
        || Buffer.byteLength(content, 'utf8') > MAX_INTEGRITY_FILE_BYTES) {
        return null;
    }
    return nodeCrypto.createHash('sha256').update(content, 'utf8').digest('hex');
});

// send() resolves with the envelope { data: verdict }, the shape server.lua reads as result.data.
// Same two verdicts, same field checks, as server.lua's verifyIntegrity() acceptance.
function integrityVerdictGrantsSessions(ack) {
    const data = ack && ack.data;
    return Boolean(data && data.antiCrackEnforced === false
        && ((data.integrityVerdict === 'VERIFIED' && data.verified === true)
            || (data.integrityVerdict === 'ADMIN_EXEMPTED' && data.verified === false)));
}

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
    try { observeReportedIntegrityDigests(payload); } catch (_) {}
    deliver(
        requestId,
        withTimeout(send('reportIntegrity', payload), 15000, 'reportIntegrity').then((ack) => {
            // Key coupling: no player transport session exists until the Panel has answered an
            // integrity report of THIS boot. Never reset on reconnect - an offline-mode grace
            // period must keep refilling the sessions it already issued.
            if (integrityVerdictGrantsSessions(ack)) integrityVerifiedThisBoot = true;
            if (integrityVerdictGrantsSessions(ack)) {
                try { rememberVerifiedIntegrityDigests(payload); } catch (_) {}
            }
            return ack;
        })
    );
});

// Deliberately NOT using deliver()/safe() here: an invalid signature is a successful round-trip
// (the Panel answered fine), not a rejected promise, so it needs its own { ok: false, error }
// shape rather than safe()'s generic resolve/reject mapping — and the files must never be handed
// to Lua unless verifyBundle() returned true.
registerPrivateExport('wailsGetUpdate', (currentVersion, requestId) => {
    // Stays just above CRITICAL_ACK_TIMEOUT_MS.getUpdate so the ACK deadline is what actually
    // reports a stalled bundle transfer, rather than this outer guard pre-empting it.
    withTimeout(send('getUpdate', { currentVersion }), 125000, 'getUpdate').then(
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
    const CLIENT_FRAME_KEYS = new Set(['v', 'sid', 'e', 'q', 'l', 'i', 'c']);
    const CLIENT_MESSAGE_KEYS = new Set(['t', 'b', 'p']);
    const KIND_LIMITS = Object.freeze({
        transport_ready: Object.freeze({ maxBytes: 8 * 1024, burst: 6 }),
        live_state: Object.freeze({ maxBytes: 64 * 1024, burst: 20 }),
        detection_report: Object.freeze({ maxBytes: 16 * 1024, burst: 12 }),
        webrtc_client_event: Object.freeze({ maxBytes: 128 * 1024, burst: 60 }),
        // Must stay above base64(EVIDENCE_UPLOAD_CHUNK_BYTES) plus the JSON envelope, or the
        // first chunk is rejected as message_kind_too_large and the capture dies with the
        // session. 32KiB raw encodes to 43692 chars; 64KiB leaves margin and stays well under
        // MAX_PLAINTEXT_BYTES.
        evidence_upload: Object.freeze({ maxBytes: 64 * 1024, burst: 4, evidenceBurst: 72 }),
        native_watch: Object.freeze({ maxBytes: 64 * 1024, burst: 60 }),
        native_invariant: Object.freeze({ maxBytes: 16 * 1024, burst: 12 }),
        // Three short strings every 4s. The burst is small on purpose: this kind feeds a lane that
        // adjudicates one sample per sequence number, so flooding it buys an attacker nothing and
        // a client sending far more than the fixed cadence is already wrong.
        ped_identity: Object.freeze({ maxBytes: 2 * 1024, burst: 8 }),
        // shared.lua drop diagnostics: four short strings, throttled per kind and event on the
        // client and capped at 30 per minute by Wails' own export. Devlog only, never a verdict.
        installed_drop: Object.freeze({ maxBytes: 2 * 1024, burst: 30 }),
        // The acknowledgement of the routing secret: one 32-hex string, sent once per
        // transport_ready. A kind missing from this table is `unsupported_message_type`, which
        // replaces the session: without this entry every join ended in "Secure client transport
        // failed" (2026-10-08, found on the owner's test server).
        routing_secret_ack: Object.freeze({ maxBytes: 1024, burst: 4 }),
        // One JPEG (at most 40 KiB, 54616 base64 characters) per request. Exceeding the burst is only
        // dropped, never a session replacement: a picture is not worth ending a join.
        screenshot: Object.freeze({ maxBytes: 64 * 1024, burst: 3 }),
        // In-game admin panel: one message per click, query, keepalive or stream signal (an offer, then
        // its ICE candidates in batches of up to eight). Over budget is a drop and a log line in
        // server.lua, never a session replacement for a staff member.
        ingame_admin: Object.freeze({ maxBytes: 96 * 1024, burst: 40 }),
        // Holder mirror: one short record per set or release, coalesced once a second and capped at
        // 10 per 10 s by client.lua. An overflow is only logged: a lost record costs one excuse, never a join.
        installed_holder: Object.freeze({ maxBytes: 2 * 1024, burst: 40 }),
        // Announcements of a script acting on another player or creating a networked entity, capped at
        // 12 per 10 s by client.lua. An overflow is only logged, like the holder mirror.
        installed_intent: Object.freeze({ maxBytes: 1024, burst: 40 }),
        // Callsite attestation (beta): batches of at most 64 call sites, at most 8 per 10 s from client.lua.
        // An overflow is only logged; a lost batch costs a comparison, never a join.
        callsite_attest: Object.freeze({ maxBytes: 16 * 1024, burst: 16 }),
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

    function randomHeartbeatKeyBatch(count) {
        // Disjoint views of fresh CSPRNG bytes; wiping every key also wipes the full batch.
        const bytes = nodeCrypto.randomBytes(count * 32);
        return Array.from({ length: count }, (_, index) => bytes.subarray(index * 32, (index + 1) * 32));
    }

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
            heartbeatKeyBatch: randomHeartbeatKeyBatch(HEARTBEAT_KEY_INITIAL_BATCH_SIZE),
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
        const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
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
                internalEventName('wails:transport:v2:violation'),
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
        if (!hasOnlyKeys(frame, CLIENT_FRAME_KEYS)) {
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
            !hasOnlyKeys(message, CLIENT_MESSAGE_KEYS)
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
        if (!kindBudget.ok && kindBudget.error === 'message_kind_rate_exceeded' && message.t === 'detection_report') {
            // A finding that keeps firing (a menu noclip trips several checks every second) is sent
            // again after every ACK, so a player who is not removed by the first report (bypass group,
            // test box) crosses this budget with perfectly valid frames. server.lua applies the same
            // limit as a plain drop; replacing the session here made that drop unreachable. The
            // report is not lost: an unacknowledged finding stays in the client's queue and rides the
            // heartbeat. Named apart so server.lua can log it without ending the session.
            return { ok: false, authenticated: false, error: 'detection_report_rate_exceeded' };
        }
        if (!kindBudget.ok && kindBudget.error === 'message_kind_rate_exceeded' && message.t === 'screenshot') {
            return { ok: false, authenticated: false, error: 'screenshot_rate_exceeded' };
        }
        if (!kindBudget.ok && kindBudget.error === 'message_kind_rate_exceeded' && message.t === 'ingame_admin') {
            return { ok: false, authenticated: false, error: 'ingame_admin_rate_exceeded' };
        }
        if (!kindBudget.ok && kindBudget.error === 'message_kind_rate_exceeded' && message.t === 'installed_holder') {
            return { ok: false, authenticated: false, error: 'installed_holder_rate_exceeded' };
        }
        if (!kindBudget.ok && kindBudget.error === 'message_kind_rate_exceeded' && message.t === 'installed_intent') {
            return { ok: false, authenticated: false, error: 'installed_intent_rate_exceeded' };
        }
        if (!kindBudget.ok && kindBudget.error === 'message_kind_rate_exceeded' && message.t === 'callsite_attest') {
            return { ok: false, authenticated: false, error: 'callsite_attest_rate_exceeded' };
        }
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
                    internalEventName('wails:transport:v2:message'),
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
        if (!integrityVerifiedThisBoot) return null;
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
        if (!integrityVerifiedThisBoot) return null;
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
        const fresh = randomHeartbeatKeyBatch(HEARTBEAT_KEY_REFILL_BATCH_SIZE);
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

// Node-only regression-test surface. CFX uses the exports registered above. A fresh plain object
// (not WailsTransportV2 itself, which stays frozen) so both this file's unrelated crypto layers —
// the per-player WailsTransportV2 above and the FXServer<->ingress-api control-plane layer below —
// can be tested from the same loaded module without either clobbering the other's surface.
if (typeof module !== 'undefined' && module.exports) {
    module.exports = Object.assign({}, WailsTransportV2, {
        // Test-only: flips the real closure variable the interlock's key coupling gates session/
        // heartbeat-key issuance on (see the resource-interlock block above), so isolated transport
        // tests can drive wailsTransportCreateSession/wailsHeartbeatKeyBatch without also standing
        // up a mocked reportIntegrity round trip. Unreachable in the real FXServer runtime - this
        // whole object only exists behind the module.exports check above.
        setIntegrityVerifiedForTests: () => { integrityVerifiedThisBoot = true; },
        integrityVerdictGrantsSessions,
        controlPlane: {
            CONTROL_PLANE_SIGNING_PUBLIC_KEY,
            controlPlaneCanonicalKeyExchangeBytes,
            controlPlaneExportPublicKey,
            verifyControlPlaneKeyExchangeResponse,
            controlPlaneEncryptAuthRequest,
            controlPlaneDecryptAuthResponse,
            controlPlaneDeriveWebSocketState,
            controlPlaneSealFrame,
            controlPlaneOpenFrame,
        },
    });
}
