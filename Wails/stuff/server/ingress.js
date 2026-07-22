const http = require('http');
const https = require('https');
const crypto = require('crypto');

// =============================================================================
// WebSocket polyfill for Node.js (FiveM environment)
// =============================================================================
// FiveM's Node.js runtime has no native WebSocket. The ws package
// must either be installed globally or bundled as a local dependency.
// Fallback: if ws cannot be found, an error is thrown with a useful message
// instead of failing silently.
// =============================================================================
let WebSocket;
let websocketSupportsHeaderOptions = false;
try {
    // Try to load the ws package (either globally or from node_modules)
    WebSocket = require('ws');
    websocketSupportsHeaderOptions = true;
} catch (e) {
    // Fallback: check whether a global WebSocket exists (for example in some
    // FiveM builds or when it has been set manually)
    if (typeof global.WebSocket === 'function') {
        WebSocket = global.WebSocket;
    } else {
        // No WebSocket available: log a clear error without terminating the
        // process, but leave the exports unusable.
        console.error('[Wails/ingress.js] CRITICAL: WebSocket not available. Please install ws package: npm install ws');
        // Define a dummy that throws an error when called
        WebSocket = function() {
            throw new Error('WebSocket not available. Install ws package.');
        };
    }
}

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

let socket = null;
let sessionInfo = null;
let connectInFlight = null;
// id -> {type, resolve}. Was previously a FIFO queue PER MESSAGE TYPE (pendingByType), matching
// whichever ack/error arrived next for that type to whichever request for that type had been
// waiting longest. That's wrong the moment one request times out: withTimeout (below) rejects the
// caller's promise but never removes the entry here, so it's still sitting at the front of the
// queue — the NEXT real ack for that type then wrongly resolves the abandoned request instead of
// the current one, and the current one times out too even though its own ack did arrive.
// Concurrent evidenceFinalize calls completing out of order could even swap evidence URLs between
// two different bans. Keying by a per-message id (echoed back by ingress-api, see ws.ts) instead of
// type makes a response match its OWN request regardless of ordering or timeouts in between.
const pendingById = new Map();
// type -> [{id, resolve}] FIFO, kept in sync alongside pendingById purely as a rolling-deploy
// fallback: an ingress-api that hasn't been redeployed with the id-echo change yet (see ws.ts)
// sends ack/error without an id at all, and matching NOTHING in that case (instead of falling back
// to the old best-effort FIFO match) would time out every single request against an older backend.
// Safe to remove once every ingress-api this file talks to is confirmed to echo id back.
const pendingByTypeFallback = new Map();
let nextMessageId = 0;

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

const RESOURCE_NAME = GetCurrentResourceName();

// FiveM exports are callable by every server resource unless the export itself checks its caller.
// This file owns the authenticated ingress socket, so an untrusted caller must never be able to
// submit bans/integrity reports, blacklist the license, replace the bridge capability, or race a
// second connection. Keep every export behind this single choke point.
function guardedExport(name, handler, rejectedValue) {
    exports(name, (...args) => {
        let invoker = null;
        try { invoker = GetInvokingResource(); } catch (_) {}
        if (invoker !== RESOURCE_NAME) {
            console.warn(`[Wails/ingress.js] rejected export ${name} from ${String(invoker)}`);
            return rejectedValue;
        }
        try { return handler(...args); }
        catch (err) {
            console.error(`[Wails/ingress.js] export ${name} failed:`, err && err.message || err);
            return rejectedValue;
        }
    });
}

guardedExport('wailsSetLogMode', (dev) => { DEV_MODE = !!dev; return true; }, false);

// Per-boot CSPRNG value created here at boot (before connect() ever runs), echoed back
// on every wails:internal:result / wails:push:* event this file triggers into Lua — see
// server.lua's INTERNAL_CAPABILITY comment for why: without it (and without server.lua's
// GetInvokingResource() check on the receiving end), any other resource on the same FXServer could
// call TriggerEvent('wails:push:console:execute', ...) directly and run arbitrary console commands
// with this resource's own ACE permissions.
let INTERNAL_CAPABILITY = null;
guardedExport('wailsInitializeInternalCapability', () => {
    if (INTERNAL_CAPABILITY === null) INTERNAL_CAPABILITY = crypto.randomBytes(16).toString('hex');
    return INTERNAL_CAPABILITY;
}, null);
// Fresh per-player bearer tokens. Lua's math.random is intentionally not used for authentication
// material; this guarded synchronous export is backed by the same OS CSPRNG as the bridge
// capability and is only callable by this resource's own server.lua.
guardedExport('wailsGenerateSessionToken', () => crypto.randomBytes(32).toString('hex'), null);

function signalTransportFatal(kind, err) {
    const detail = err && (err.stack || err.message) || String(err);
    console.error(`[Wails/ingress.js] ${kind}:`, detail);
    if (INTERNAL_CAPABILITY) {
        try { TriggerEvent('wails:push:transport:fatal', String(detail).slice(0, 512), INTERNAL_CAPABILITY); } catch (_) {}
    }
}
process.on('unhandledRejection', (err) => signalTransportFatal('UNHANDLED REJECTION', err));
process.on('uncaughtException', (err) => signalTransportFatal('UNCAUGHT EXCEPTION', err));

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
let _execSync = null;
try {
    _execSync = require('child_process').execSync;
} catch (e) {}

guardedExport('wailsHasUnsafeChildProcessPermission', () => {
    if (typeof _execSync !== 'function') return false;
    try {
        // Match the proven old Wails check: requiring the module alone is not enough; spawning a
        // harmless command proves that FXServer granted the actual child-process capability.
        _execSync('echo wails', { windowsHide: true, timeout: 1000 });
        return true;
    } catch (e) {
        return false;
    }
}, false);

const DEBUG_TOOL_PROCESSES = [
    'wireshark.exe',
    'fiddler.exe',
    'fiddler.webui.exe',
    'httpdebuggerui.exe',
    'httpdebuggersvc.exe',
    'charles.exe',
    'mitmproxy.exe',
];

guardedExport('wailsCheckDebugTools', () => {
    if (process.platform !== 'win32' || !_execSync) return null;
    try {
        const stdout = _execSync('tasklist').toString().toLowerCase();
        for (const proc of DEBUG_TOOL_PROCESSES) {
            if (stdout.includes(proc)) return proc;
        }
    } catch (e) {}
    return null;
}, null);

// checkHooks-equivalent (ported from the pre-rewrite project's auth.js) - detects a monkey-patched
// execSync itself, which would otherwise let something intercept/fake the debug-tool scan above.
// Deliberately NOT the original's exact-string comparison (that hardcoded the ENTIRE whitespace-
// normalized function body, which Node's own internal execSync implementation can legitimately
// differ on release-to-release, a real false-positive risk across Node versions) - instead checks
// for the presence of the specific internal calls genuine execSync always makes. A full
// replacement or wrapper is very unlikely to reproduce all three by coincidence. Returns the
// reason string (not null) on mismatch, matching server.lua's other experimental (log-only until
// confirmed clean) checks - this one funnels into that same gate, not straight to a ban.
guardedExport('wailsCheckExecSyncHook', () => {
    if (!_execSync) return null;
    try {
        const src = _execSync.toString().replace(/\s+/g, ' ').trim();
        const expectedCalls = ['normalizeExecArgs', 'spawnSync', 'checkExecSyncError'];
        for (const name of expectedCalls) {
            if (!src.includes(name)) return 'execSync missing expected internal call: ' + name;
        }
    } catch (e) {}
    return null;
}, null);

// Anti-replay/anti-probing check (ported from the pre-rewrite project's checkifstarted/
// justsomethingshehehe export-call-sequence tricks). server.lua's checkExportCallSequence calls
// this exactly twice, once at boot, and expects exactly these two values back in order - a state
// machine bound to ordinal call count, not to any argument, so anything else invoking this export
// out of band (a companion script probing/replaying it, or Lua code calling it again later) throws
// the count off and the third-or-later call reports itself as the tamper signal directly, since at
// that point the only legitimate caller has already gotten its two expected calls.
let _callSequenceCount = 0;
guardedExport('wailsCheckCallSequence', () => {
    _callSequenceCount += 1;
    if (_callSequenceCount === 1) return 'wails_seq_1';
    if (_callSequenceCount === 2) return 'wails_seq_2';
    return 'called_out_of_sequence (count=' + _callSequenceCount + ')';
}, 'untrusted_export_caller');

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
            ...(err && typeof err.callerIp === 'string' ? { callerIp: err.callerIp } : {})
        })
    );
}

function authRequest(version) {
    log('auth: sending POST', new URL('/auth', ingressUrl).toString());
    return new Promise((resolve, reject) => {
        const serverName = GetConvar('sv_hostname', '');
        const body = JSON.stringify(serverName ? { version, serverName } : { version });
        const url = new URL('/auth', ingressUrl);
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
                let raw = '';
                res.on('data', (chunk) => {
                    raw += chunk;
                });
                res.on('end', () => {
                    log('auth: response', res.statusCode, raw);
                    let parsed = null;
                    try {
                        parsed = JSON.parse(raw);
                    } catch (e) {
                        /* leave null */
                    }
                    if (res.statusCode >= 200 && res.statusCode < 300 && parsed) {
                        resolve(parsed);
                    } else {
                        const detail = parsed && parsed.error ? parsed.error : raw;
                        const ipHint = parsed && parsed.callerIp ? ` (this server's IP: ${parsed.callerIp} — set it on the license in the Panel)` : '';
                        const authError = new Error(`auth failed: ${detail}${ipHint}`);
                        authError.errorCode = detail;
                        if (parsed && parsed.callerIp) authError.callerIp = parsed.callerIp;
                        reject(authError);
                    }
                });
            }
        );
        req.on('error', (err) => {
            log('auth: request error', err);
            reject(err);
        });
        req.write(body);
        req.end();
    });
}

function send(type, payload) {
    return new Promise((resolve, reject) => {
        const activeSocket = socket;
        if (!activeSocket || activeSocket.readyState !== 1 /* OPEN */) {
            reject(new Error('not_connected'));
            return;
        }
        nextMessageId += 1;
        const id = nextMessageId;
        const entry = { id, type, resolve, reject, socket: activeSocket, timer: null };
        pendingById.set(id, entry);
        if (!pendingByTypeFallback.has(type)) pendingByTypeFallback.set(type, []);
        pendingByTypeFallback.get(type).push(entry);
        // Safety-net only, decoupled from whatever timeout the caller applies via withTimeout()
        // below (10-15s depending on call site) — this just guarantees a request that NEVER gets a
        // response (socket goes away without a clean 'close', server hangs) can't sit in either map
        // forever. Deliberately longer than every timeout currently in use.
        entry.timer = setTimeout(() => {
            if (!pendingById.has(id)) return;
            removePending(id, entry);
            reject(new Error(`${type}_response_timeout`));
        }, 30000);
        try {
            activeSocket.send(JSON.stringify(payload === undefined ? { type, id } : { type, payload, id }));
        } catch (err) {
            removePending(id, entry);
            reject(err);
        }
    });
}

function removePending(id, entry) {
    pendingById.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    const queue = pendingByTypeFallback.get(entry.type);
    if (!queue) return;
    const idx = queue.indexOf(entry);
    if (idx !== -1) queue.splice(idx, 1);
}

// Evidence chunks are deliberately fire-and-forget: the WebSocket keeps frame order, while the
// finalization request below waits for ingress to flush the whole capture to disk and returns its
// protected Panel URL. Waiting on every 18KB chunk would stall the FiveM event loop for seconds.
function sendUnacknowledged(type, payload) {
    if (!socket || socket.readyState !== 1 /* OPEN */) return false;
    try {
        socket.send(JSON.stringify({ type, payload }));
        return true;
    } catch (_) {
        return false;
    }
}

function settlePending(type, id, ok, value) {
    if (Number.isSafeInteger(id)) {
        const entry = pendingById.get(id);
        if (!entry) return; // already timed out (30s safety-net above), or a stray/duplicate delivery
        if (entry.type !== type) {
            removePending(id, entry);
            const mismatch = new Error(`response_type_mismatch:${entry.type}:${type}`);
            entry.reject(mismatch);
            signalTransportFatal('INGRESS PROTOCOL MISMATCH', mismatch);
            try { if (socket && socket.readyState === 1) socket.close(1008, 'protocol_mismatch'); } catch (_) {}
            return;
        }
        removePending(id, entry);
        if (ok) entry.resolve({ data: value });
        else entry.reject(new Error(typeof value === 'string' ? value : 'ingress_error'));
        return;
    }
    // No id on the response at all — ingress-api hasn't been redeployed with the id-echo change
    // yet (see pendingByTypeFallback's own comment). Fall back to the old best-effort FIFO match
    // instead of matching nothing, so this still works (imperfectly, under concurrent same-type
    // requests, exactly like before this file's id-based rewrite) against an older backend.
    const queue = pendingByTypeFallback.get(type);
    if (!queue || queue.length !== 1) return; // ambiguous: never recreate the old response swap
    const entry = queue[0];
    removePending(entry.id, entry);
    if (ok) entry.resolve({ data: value });
    else entry.reject(new Error(typeof value === 'string' ? value : 'ingress_error'));
}

function connectOnce(version) {
    return authRequest(version).then((auth) => {
        log('auth ok, session token acquired, opening websocket', `${wsUrl}/ws`);
        return new Promise((resolve, reject) => {
            let ws;
            let handshakeSettled = false;
            let handshakeTimer = null;
            const failHandshake = (err) => {
                if (handshakeSettled) return;
                handshakeSettled = true;
                if (handshakeTimer) clearTimeout(handshakeTimer);
                try { if (ws && ws.readyState < 2) ws.close(1000, 'handshake_failed'); } catch (_) {}
                reject(err instanceof Error ? err : new Error(String(err)));
            };
            try {
                if (websocketSupportsHeaderOptions) {
                    ws = new WebSocket(`${wsUrl}/ws`, {
                        headers: {
                            ...ingressHeaders,
                            Authorization: `Bearer ${auth.sessionToken}`
                        }
                    });
                } else {
                    // WHATWG/global WebSocket has no custom-header option. Keep this runtime
                    // fallback operational via the ingress-api's rolling query-token fallback.
                    ws = new WebSocket(`${wsUrl}/ws?sessionToken=${encodeURIComponent(auth.sessionToken)}`);
                }
            } catch (err) {
                log('failed to construct WebSocket:', err);
                reject(err);
                return;
            }
            handshakeTimer = setTimeout(() => failHandshake(new Error('websocket_handshake_timeout')), 9500);

            const onFirstMessage = (event) => {
                log('websocket: first message', event.data);
                let message;
                try {
                    message = JSON.parse(String(event.data));
                } catch (e) {
                    failHandshake(new Error('first message was not valid JSON'));
                    return;
                }
                if (!message || typeof message !== 'object' || Array.isArray(message) || message.type !== 'connected') {
                    failHandshake(new Error(`unexpected first message: ${message && message.type}`));
                    return;
                }
                if (handshakeSettled) return;
                handshakeSettled = true;
                clearTimeout(handshakeTimer);
                sessionInfo = {
                    serverName: message.serverName,
                    configuration: message.configuration,
                    latestVersion: auth.latestVersion
                };
                socket = ws;
                resolve({
                    serverName: sessionInfo.serverName,
                    configuration: sessionInfo.configuration,
                    latestVersion: sessionInfo.latestVersion
                });
            };

            ws.addEventListener('open', () => log('websocket: open event fired'), { once: true });
            ws.addEventListener('message', onFirstMessage, { once: true });
            ws.addEventListener('error', (event) => {
                log('websocket: error event', event.message || event);
                failHandshake(new Error(event.message || 'websocket_error'));
            }, { once: true });

            ws.addEventListener('message', (event) => {
                if (event.data === undefined) return;
                let message;
                try { message = JSON.parse(String(event.data)); }
                catch (_) {
                    log('websocket: malformed JSON from ingress, closing');
                    try { ws.close(1008, 'invalid_json'); } catch (_) {}
                    return;
                }
                if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') {
                    log('websocket: invalid message envelope from ingress, closing');
                    try { ws.close(1008, 'invalid_envelope'); } catch (_) {}
                    return;
                }
                if (message.type === 'connected') return; // handled above, once
                if (message.type === 'error') {
                    settlePending(message.for, message.id, false, message.error);
                } else if (message.type.endsWith(':ack')) {
                    settlePending(message.type.slice(0, -4), message.id, true, message.data);
                } else {
                    log('push message received:', message.type);
                    TriggerEvent('wails:push:' + message.type, JSON.stringify(message), INTERNAL_CAPABILITY);
                }
            });

            ws.addEventListener('close', (event) => {
                log('websocket: closed', event && event.code, event && event.reason);
                if (!handshakeSettled) {
                    handshakeSettled = true;
                    if (handshakeTimer) clearTimeout(handshakeTimer);
                    reject(new Error('socket_closed_during_handshake'));
                }
                if (socket === ws) {
                    socket = null;
                    sessionInfo = null;
                }
                for (const [id, entry] of [...pendingById.entries()]) {
                    if (entry.socket !== ws) continue;
                    removePending(id, entry);
                    entry.reject(new Error('socket_closed'));
                }
            });
        });
    });
}

function connect(version) {
    if (socket && socket.readyState === 1 && sessionInfo) return Promise.resolve(sessionInfo);
    if (connectInFlight) return connectInFlight;
    const attempt = connectOnce(version);
    let wrapped;
    wrapped = attempt.finally(() => {
        if (connectInFlight === wrapped) connectInFlight = null;
    });
    connectInFlight = wrapped;
    return wrapped;
}

function deliverResult(requestId, result) {
    TriggerEvent('wails:internal:result', requestId, JSON.stringify(result), INTERNAL_CAPABILITY);
}

function deliver(requestId, promise) {
    safe(promise).then((result) => deliverResult(requestId, result));
}

function deliverAction(requestId, action) {
    // Promise.resolve().then also turns synchronous JSON.parse/socket errors into the normal
    // requestId result path instead of escaping the export and leaving Lua waiting for a timeout.
    deliver(requestId, Promise.resolve().then(action));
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

const UPDATE_FILE_PATHS = new Set([
    'fxmanifest.lua',
    'stuff/client/client.lua',
    'stuff/server/ingress.js',
    'stuff/server/server.lua',
    'web/ui.html',
    'web/ui.js'
]);
const MAX_UPDATE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_UPDATE_TOTAL_BYTES = 100 * 1024 * 1024;

function hasValidBundleShape(bundle) {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return false;
    if (typeof bundle.version !== 'string' || bundle.version.length < 1 || bundle.version.length > 50) return false;
    if (typeof bundle.signature !== 'string' || bundle.signature.length < 1 || bundle.signature.length > 200) return false;
    if (!Array.isArray(bundle.files) || bundle.files.length !== UPDATE_FILE_PATHS.size) return false;

    const seen = new Set();
    let totalBytes = 0;
    for (const file of bundle.files) {
        if (!file || typeof file !== 'object' || Array.isArray(file)) return false;
        if (typeof file.path !== 'string' || !UPDATE_FILE_PATHS.has(file.path) || seen.has(file.path)) return false;
        if (typeof file.contentBase64 !== 'string' || file.contentBase64.length < 1) return false;
        const decoded = Buffer.from(file.contentBase64, 'base64');
        if (decoded.toString('base64') !== file.contentBase64 || decoded.length > MAX_UPDATE_FILE_BYTES) return false;
        totalBytes += decoded.length;
        if (totalBytes > MAX_UPDATE_TOTAL_BYTES) return false;
        seen.add(file.path);
    }
    return seen.size === UPDATE_FILE_PATHS.size;
}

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
        if (!hasValidBundleShape(bundle)) return false;
        const canonicalBytes = canonicalUpdateBytes(bundle.version, bundle.files);
        return crypto.verify(null, canonicalBytes, WAILS_UPDATE_PUBLIC_KEY, Buffer.from(bundle.signature, 'base64'));
    } catch (e) {
        log('verifyBundle: error verifying signature:', e);
        return false;
    }
}

guardedExport('wailsConnect', (version, requestId) => deliver(requestId, withTimeout(connect(version), 10000, 'connect')));
guardedExport('wailsIsConnected', () => socket !== null && socket.readyState === 1, false);
guardedExport('wailsHeartbeat', (isOnline, playerCount, maxSlots, version, requestId) =>
    deliver(requestId, withTimeout(send('heartbeat', { isOnline, playerCount, maxSlots, version }), 10000, 'heartbeat'))
);
guardedExport('wailsSyncPlayers', (playersJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('players', { players: JSON.parse(playersJson) }), 10000, 'players'))
);
guardedExport('wailsSyncLiveState', (playersJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('playerState', { players: JSON.parse(playersJson) }), 10000, 'playerState'))
);
guardedExport('wailsEvidenceStart', (payloadJson) => sendUnacknowledged('evidenceStart', JSON.parse(payloadJson)), false);
guardedExport('wailsEvidenceChunk', (payloadJson) => sendUnacknowledged('evidenceChunk', JSON.parse(payloadJson)), false);
guardedExport('wailsEvidenceFinalize', (payloadJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('evidenceFinalize', JSON.parse(payloadJson)), 15000, 'evidenceFinalize'))
);
guardedExport('wailsSyncWebrtcEvent', (eventJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('webrtcClientEvent', JSON.parse(eventJson)), 10000, 'webrtcClientEvent'))
);
guardedExport('wailsReportBan', (banJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('ban', JSON.parse(banJson)), 10000, 'ban'))
);
guardedExport('wailsFetchBans', (requestId) =>
    deliver(requestId, withTimeout(send('getBans'), 10000, 'getBans'))
);
guardedExport('wailsReportLogs', (logsJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('logs', { logs: JSON.parse(logsJson) }), 10000, 'logs'))
);
guardedExport('wailsReportHealth', (healthJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('healthReport', JSON.parse(healthJson)), 10000, 'healthReport'))
);
// Native-watch reports (see server.lua's native-watch section) — both client-relayed value changes
// and server-side client/server mismatch alerts flow through this one export.
guardedExport('wailsReportNativeWatch', (payloadJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('nativeWatch', JSON.parse(payloadJson)), 10000, 'nativeWatch'))
);
guardedExport('wailsBlacklist', (reason, requestId) =>
    deliver(requestId, withTimeout(send('blacklist', { reason }), 10000, 'blacklist'))
);
// Resource integrity check (anti-crack): server.lua reads a fixed set of security-critical local
// files and reports them here; the Panel compares against the signed release bundle it already
// has on file and blacklists the license on any mismatch. Pure transport, no crypto here — the
// comparison is entirely server-side against the Panel's own DB (see Panel CLAUDE.md).
guardedExport('wailsReportIntegrity', (payloadJson, requestId) =>
    deliverAction(requestId, () => withTimeout(send('reportIntegrity', JSON.parse(payloadJson)), 15000, 'reportIntegrity'))
);

// Deliberately NOT using deliver()/safe() here: an invalid signature is a successful round-trip
// (the Panel answered fine), not a rejected promise, so it needs its own { ok: false, error }
// shape rather than safe()'s generic resolve/reject mapping — and the files must never be handed
// to Lua unless verifyBundle() returned true.
guardedExport('wailsGetUpdate', (currentVersion, requestId) => {
    withTimeout(send('getUpdate', { currentVersion }), 15000, 'getUpdate').then(
        (ack) => {
            try {
                const data = ack && ack.data;
                if (!data || data.upToDate) {
                    deliverResult(requestId, { ok: true, upToDate: true });
                    return;
                }
                const bundle = data.bundle;
                if (!bundle || !verifyBundle(bundle)) {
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
