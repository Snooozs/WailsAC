const http = require('http');
const https = require('https');

// =============================================================================
// WebSocket polyfill for Node.js (FiveM environment)
// =============================================================================
// FiveM's Node.js runtime has no native WebSocket. The ws package
// must either be installed globally or bundled as a local dependency.
// Fallback: if ws cannot be found, an error is thrown with a useful message
// instead of failing silently.
// =============================================================================
let WebSocket;
try {
    // Try to load the ws package (either globally or from node_modules)
    WebSocket = require('ws');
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
const pendingByType = new Map();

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

exports('wailsSetLogMode', (dev) => { DEV_MODE = !!dev; });

process.on('unhandledRejection', (err) => log('UNHANDLED REJECTION:', err && err.stack || err));
process.on('uncaughtException', (err) => log('UNCAUGHT EXCEPTION:', err && err.stack || err));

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

exports('wailsHasUnsafeChildProcessPermission', () => {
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

const DEBUG_TOOL_PROCESSES = [
    'wireshark.exe',
    'fiddler.exe',
    'fiddler.webui.exe',
    'httpdebuggerui.exe',
    'httpdebuggersvc.exe',
    'charles.exe',
    'mitmproxy.exe',
];

exports('wailsCheckDebugTools', () => {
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
exports('wailsCheckExecSyncHook', () => {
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
exports('wailsCheckCallSequence', () => {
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
        if (!socket || socket.readyState !== 1 /* OPEN */) {
            reject(new Error('not_connected'));
            return;
        }
        if (!pendingByType.has(type)) pendingByType.set(type, []);
        pendingByType.get(type).push(resolve);
        socket.send(JSON.stringify(payload === undefined ? { type } : { type, payload }));
    });
}

// Evidence chunks are deliberately fire-and-forget: the WebSocket keeps frame order, while the
// finalization request below waits for ingress to flush the whole capture to disk and returns its
// protected Panel URL. Waiting on every 18KB chunk would stall the FiveM event loop for seconds.
function sendUnacknowledged(type, payload) {
    if (!socket || socket.readyState !== 1 /* OPEN */) return false;
    socket.send(JSON.stringify({ type, payload }));
    return true;
}

function settlePending(type, ok, value) {
    const queue = pendingByType.get(type);
    if (!queue || queue.length === 0) return;
    const resolve = queue.shift();
    resolve(ok ? { data: value } : Promise.reject(new Error(value)));
}

function connect(version) {
    return authRequest(version).then((auth) => {
        log('auth ok, session token acquired, opening websocket', `${wsUrl}/ws?sessionToken=...`);
        return new Promise((resolve, reject) => {
            let ws;
            try {
                ws = new WebSocket(`${wsUrl}/ws?sessionToken=${auth.sessionToken}`, {
                    headers: ingressHeaders
                });
            } catch (err) {
                log('failed to construct WebSocket:', err);
                reject(err);
                return;
            }

            const onFirstMessage = (event) => {
                log('websocket: first message', event.data);
                let message;
                try {
                    message = JSON.parse(event.data);
                } catch (e) {
                    reject(new Error(`first message not JSON: ${event.data}`));
                    return;
                }
                if (message.type !== 'connected') {
                    reject(new Error(`unexpected first message: ${message.type}`));
                    return;
                }
                sessionInfo = {
                    serverName: message.serverName,
                    configuration: message.configuration
                };
                socket = ws;
                resolve({
                    serverName: sessionInfo.serverName,
                    configuration: sessionInfo.configuration,
                    latestVersion: auth.latestVersion
                });
            };

            ws.addEventListener('open', () => log('websocket: open event fired'), { once: true });
            ws.addEventListener('message', onFirstMessage, { once: true });
            ws.addEventListener('error', (event) => {
                log('websocket: error event', event.message || event);
                reject(new Error(event.message || 'websocket_error'));
            }, { once: true });

            ws.addEventListener('message', (event) => {
                if (event.data === undefined) return;
                const message = JSON.parse(event.data);
                if (message.type === 'connected') return; // handled above, once
                if (message.type === 'error') {
                    settlePending(message.for, false, message.error);
                } else if (message.type.endsWith(':ack')) {
                    settlePending(message.type.slice(0, -4), true, message.data);
                } else {
                    log('push message received:', message.type);
                    TriggerEvent('wails:push:' + message.type, JSON.stringify(message));
                }
            });

            ws.addEventListener('close', (event) => {
                log('websocket: closed', event && event.code, event && event.reason);
                socket = null;
                sessionInfo = null;
                for (const queue of pendingByType.values()) {
                    while (queue.length) queue.shift()(Promise.reject(new Error('socket_closed')));
                }
            });
        });
    });
}

function deliverResult(requestId, result) {
    TriggerEvent('wails:internal:result', requestId, JSON.stringify(result));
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
const crypto = require('crypto');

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
        const canonicalBytes = canonicalUpdateBytes(bundle.version, bundle.files);
        return crypto.verify(null, canonicalBytes, WAILS_UPDATE_PUBLIC_KEY, Buffer.from(bundle.signature, 'base64'));
    } catch (e) {
        log('verifyBundle: error verifying signature:', e);
        return false;
    }
}

exports('wailsConnect', (version, requestId) => deliver(requestId, withTimeout(connect(version), 10000, 'connect')));
exports('wailsIsConnected', () => socket !== null && socket.readyState === 1);
exports('wailsHeartbeat', (isOnline, playerCount, maxSlots, version, requestId) =>
    deliver(requestId, withTimeout(send('heartbeat', { isOnline, playerCount, maxSlots, version }), 10000, 'heartbeat'))
);
exports('wailsSyncPlayers', (playersJson, requestId) =>
    deliver(requestId, withTimeout(send('players', { players: JSON.parse(playersJson) }), 10000, 'players'))
);
exports('wailsSyncLiveState', (playersJson, requestId) =>
    deliver(requestId, withTimeout(send('playerState', { players: JSON.parse(playersJson) }), 10000, 'playerState'))
);
exports('wailsEvidenceStart', (payloadJson) => sendUnacknowledged('evidenceStart', JSON.parse(payloadJson)));
exports('wailsEvidenceChunk', (payloadJson) => sendUnacknowledged('evidenceChunk', JSON.parse(payloadJson)));
exports('wailsEvidenceFinalize', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('evidenceFinalize', JSON.parse(payloadJson)), 15000, 'evidenceFinalize'))
);
exports('wailsSyncWebrtcEvent', (eventJson, requestId) =>
    deliver(requestId, withTimeout(send('webrtcClientEvent', JSON.parse(eventJson)), 10000, 'webrtcClientEvent'))
);
exports('wailsReportBan', (banJson, requestId) =>
    deliver(requestId, withTimeout(send('ban', JSON.parse(banJson)), 10000, 'ban'))
);
exports('wailsFetchBans', (requestId) =>
    deliver(requestId, withTimeout(send('getBans'), 10000, 'getBans'))
);
exports('wailsReportLogs', (logsJson, requestId) =>
    deliver(requestId, withTimeout(send('logs', { logs: JSON.parse(logsJson) }), 10000, 'logs'))
);
exports('wailsReportHealth', (healthJson, requestId) =>
    deliver(requestId, withTimeout(send('healthReport', JSON.parse(healthJson)), 10000, 'healthReport'))
);
// Native-watch reports (see server.lua's native-watch section) — both client-relayed value changes
// and server-side client/server mismatch alerts flow through this one export.
exports('wailsReportNativeWatch', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('nativeWatch', JSON.parse(payloadJson)), 10000, 'nativeWatch'))
);
exports('wailsBlacklist', (reason, requestId) =>
    deliver(requestId, withTimeout(send('blacklist', { reason }), 10000, 'blacklist'))
);
// Resource integrity check (anti-crack): server.lua reads a fixed set of security-critical local
// files and reports them here; the Panel compares against the signed release bundle it already
// has on file and blacklists the license on any mismatch. Pure transport, no crypto here — the
// comparison is entirely server-side against the Panel's own DB (see Panel CLAUDE.md).
exports('wailsReportIntegrity', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('reportIntegrity', JSON.parse(payloadJson)), 15000, 'reportIntegrity'))
);

// Deliberately NOT using deliver()/safe() here: an invalid signature is a successful round-trip
// (the Panel answered fine), not a rejected promise, so it needs its own { ok: false, error }
// shape rather than safe()'s generic resolve/reject mapping — and the files must never be handed
// to Lua unless verifyBundle() returned true.
exports('wailsGetUpdate', (currentVersion, requestId) => {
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
