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
const pendingById = new Map();
const outboundRequestPrefix = crypto.randomBytes(12).toString('hex');
let outboundRequestCounter = 0;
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

// CFX exports are process-local but callable by every server resource. Wails' ingress exports are
// private implementation details and include transport/session secrets, so every invocation must
// originate from this resource. The same per-boot capability authenticates JS->Lua local events;
// an unrelated resource can guess an event name but cannot manufacture this value.
const registerCfxExport = exports;
const currentResourceName = typeof global.GetCurrentResourceName === 'function'
    ? global.GetCurrentResourceName()
    : null;
const internalEventCapability = crypto.randomBytes(32).toString('hex');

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
        outboundRequestCounter += 1;
        const requestId = `${outboundRequestPrefix}-${outboundRequestCounter.toString(36)}`;
        const expiresAt = setTimeout(() => {
            const pending = pendingById.get(requestId);
            if (!pending) return;
            pendingById.delete(requestId);
            pending.reject(new Error(`${type}_ack_timeout`));
        }, 30000);
        pendingById.set(requestId, { type, resolve, reject, expiresAt });
        socket.send(JSON.stringify(payload === undefined
            ? { type, requestId }
            : { type, requestId, payload }));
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

function settlePending(requestId, type, ok, value) {
    if (typeof requestId !== 'string') return;
    const pending = pendingById.get(requestId);
    if (!pending || pending.type !== type) return;
    pendingById.delete(requestId);
    clearTimeout(pending.expiresAt);
    if (ok) pending.resolve({ data: value });
    else pending.reject(new Error(value));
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
                    configuration: message.configuration,
                    runtimeSettings: message.runtimeSettings,
                    gameplayProofEnabled: message.gameplayProofEnabled === true
                };
                socket = ws;
                resolve({
                    serverName: sessionInfo.serverName,
                    configuration: sessionInfo.configuration,
                    runtimeSettings: sessionInfo.runtimeSettings,
                    gameplayProofEnabled: sessionInfo.gameplayProofEnabled,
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
                let message;
                try {
                    message = JSON.parse(event.data);
                } catch (_) {
                    log('websocket: rejected malformed JSON message');
                    ws.close(1008, 'invalid_json');
                    return;
                }
                if (!message || typeof message.type !== 'string') {
                    log('websocket: rejected message without a type');
                    return;
                }
                if (message.type === 'connected') return; // handled above, once
                if (message.type === 'error') {
                    settlePending(message.requestId, message.for, false, message.error);
                } else if (message.type.endsWith(':ack')) {
                    settlePending(message.requestId, message.type.slice(0, -4), true, message.data);
                } else {
                    if (!ALLOWED_DOWNSTREAM_PUSH_TYPES.has(message.type)) {
                        log('ignored unknown downstream push type:', message.type);
                        return;
                    }
                    log('push message received:', message.type);
                    TriggerEvent('wails:push:' + message.type, internalEventCapability, JSON.stringify(message));
                }
            });

            ws.addEventListener('close', (event) => {
                log('websocket: closed', event && event.code, event && event.reason);
                socket = null;
                sessionInfo = null;
                for (const [requestId, pending] of pendingById.entries()) {
                    pendingById.delete(requestId);
                    clearTimeout(pending.expiresAt);
                    pending.reject(new Error('socket_closed'));
                }
            });
        });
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
        const canonicalBytes = canonicalUpdateBytes(bundle.version, bundle.files);
        return crypto.verify(null, canonicalBytes, WAILS_UPDATE_PUBLIC_KEY, Buffer.from(bundle.signature, 'base64'));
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
    const aesKey = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const encryptedKey = crypto.publicEncrypt(
        { key: WAILS_DEVLOG_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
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

registerPrivateExport('wailsConnect', (version, requestId) => deliver(requestId, withTimeout(connect(version), 10000, 'connect')));
registerPrivateExport('wailsIsConnected', () => socket !== null && socket.readyState === 1);
registerPrivateExport('wailsHeartbeat', (isOnline, playerCount, maxSlots, version, requestId) =>
    deliver(requestId, withTimeout(send('heartbeat', { isOnline, playerCount, maxSlots, version }), 10000, 'heartbeat'))
);
registerPrivateExport('wailsSyncPlayers', (playersJson, requestId) =>
    deliver(requestId, withTimeout(send('players', { players: JSON.parse(playersJson) }), 10000, 'players'))
);
registerPrivateExport('wailsSyncLiveState', (playersJson, requestId) =>
    deliver(requestId, withTimeout(send('playerState', { players: JSON.parse(playersJson) }), 10000, 'playerState'))
);
registerPrivateExport('wailsEvidenceStart', (payloadJson) => sendUnacknowledged('evidenceStart', JSON.parse(payloadJson)));
registerPrivateExport('wailsEvidenceChunk', (payloadJson) => sendUnacknowledged('evidenceChunk', JSON.parse(payloadJson)));
registerPrivateExport('wailsEvidenceFinalize', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('evidenceFinalize', JSON.parse(payloadJson)), 15000, 'evidenceFinalize'))
);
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
registerPrivateExport('wailsFetchBans', (requestId) =>
    deliver(requestId, withTimeout(send('getBans'), 10000, 'getBans'))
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
// Resource integrity check (anti-crack): server.lua reads a fixed set of security-critical local
// files and reports them here; the Panel compares against the signed release bundle it already
// has on file and blacklists the license on any mismatch. Pure transport, no crypto here — the
// comparison is entirely server-side against the Panel's own DB (see Panel CLAUDE.md).
registerPrivateExport('wailsReportIntegrity', (payloadJson, requestId) =>
    deliver(requestId, withTimeout(send('reportIntegrity', JSON.parse(payloadJson)), 15000, 'reportIntegrity'))
);

// Deliberately NOT using deliver()/safe() here: an invalid signature is a successful round-trip
// (the Panel answered fine), not a rejected promise, so it needs its own { ok: false, error }
// shape rather than safe()'s generic resolve/reject mapping — and the files must never be handed
// to Lua unless verifyBundle() returned true.
registerPrivateExport('wailsGetUpdate', (currentVersion, requestId) => {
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
    const MAX_FRAME_JSON_BYTES = 3 * 1024 * 1024;
    const MAX_CIPHERTEXT_BYTES = 2 * 1024 * 1024;
    const MAX_FRAMES_PER_WINDOW = 2400;
    const FRAME_RATE_WINDOW_MS = 10000;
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
        while (value.length < length) value += crypto.randomBytes(length).toString('hex');
        return value.slice(0, length);
    }

    // Registered once per resource boot. Per-player keys/sessions remain independent even though
    // the opaque carrier names are shared; registering new handlers per join would leak handlers.
    const C2S_LANES = Object.freeze(LANE_LENGTHS.map(randomEventName));
    const S2C_LANES = Object.freeze(LANE_LENGTHS.map(randomEventName));
    const sessions = new Map();

    function randomUint64Start() {
        return BigInt('0x' + crypto.randomBytes(6).toString('hex')) + 1n;
    }

    function deriveKey(secret, sessionId, direction) {
        return Buffer.from(crypto.hkdfSync(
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
        return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && crypto.timingSafeEqual(a, b);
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
            message.p = crypto.randomBytes(Math.ceil(needed * 0.75) + 2).toString('base64').slice(0, needed);
            encoded = JSON.stringify(message);
        }
        return Buffer.from(encoded, 'utf8');
    }

    function newSession(src) {
        const secret = crypto.randomBytes(32);
        const sessionId = crypto.randomBytes(16).toString('hex');
        const c2sStart = randomUint64Start();
        const s2cStart = randomUint64Start();
        const epoch = crypto.randomBytes(4).readUInt32BE(0) || 1;
        const session = {
            src,
            sessionId,
            epoch,
            secret,
            c2sKey: deriveKey(secret, sessionId, 'c2s'),
            s2cKey: deriveKey(secret, sessionId, 's2c'),
            c2sPrefix: crypto.randomBytes(IV_PREFIX_BYTES),
            s2cPrefix: crypto.randomBytes(IV_PREFIX_BYTES),
            c2sStart,
            s2cNext: s2cStart,
            s2cStart,
            c2sReplay: { max: c2sStart - 1n, bitmap: 0n },
            frameWindowAt: Date.now(),
            frameCount: 0,
            // One-time Poly1305 key batch for the client's own liveness heartbeat (separate from the
            // AES-GCM transport above) - real per-session CSPRNG output instead of a hardcoded
            // constant or a derived key. Node's crypto.randomBytes, same trust level as the
            // transport secret itself; Lua's math.random is not used here on purpose (see
            // server.lua's generateToken comment). Generated once up front so a redundant
            // sendClientInit re-fire (see wailsHeartbeatKeyBatch below) returns the same batch
            // instead of silently rotating it out from under an already-running heartbeat thread -
            // the same bug class server.lua's own comment on this describes for the old design.
            heartbeatKeyBatch: Array.from({ length: HEARTBEAT_KEY_INITIAL_BATCH_SIZE }, () => crypto.randomBytes(32)),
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
        session.secret.fill(0);
        session.c2sKey.fill(0);
        session.s2cKey.fill(0);
        session.c2sPrefix.fill(0);
        session.s2cPrefix.fill(0);
        for (const key of session.heartbeatKeyBatch) key.fill(0);
        sessions.delete(src);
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

    function rateAllowed(session) {
        const now = Date.now();
        if (now - session.frameWindowAt >= FRAME_RATE_WINDOW_MS) {
            session.frameWindowAt = now;
            session.frameCount = 0;
        }
        session.frameCount += 1;
        return session.frameCount <= MAX_FRAMES_PER_WINDOW;
    }

    function encryptServerFrame(session, kind, body, laneIndex) {
        if (!Number.isInteger(laneIndex) || laneIndex < 0 || laneIndex >= S2C_LANES.length) return null;
        const sequence = session.s2cNext;
        if (sequence > MAX_UINT64) return null;
        session.s2cNext += 1n;

        const iv = ivFor(session.s2cPrefix, sequence);
        const aad = buildAad(session.sessionId, session.epoch, sequence.toString(), laneIndex);
        const cipher = crypto.createCipheriv('aes-256-gcm', session.s2cKey, iv, { authTagLength: AUTH_TAG_BYTES });
        cipher.setAAD(aad);
        const encrypted = Buffer.concat([cipher.update(paddedPlaintext(kind, body)), cipher.final()]);
        const ciphertext = Buffer.concat([encrypted, cipher.getAuthTag()]);
        return JSON.stringify({
            v: PROTOCOL_VERSION,
            sid: session.sessionId,
            e: session.epoch,
            q: sequence.toString(),
            l: laneIndex,
            i: iv.toString('base64'),
            c: ciphertext.toString('base64'),
        });
    }

    function emitViolation(src, reason, detail) {
        if (typeof emit !== 'function') return;
            emit(
                'wails:transport:v2:violation',
                internalEventCapability,
                src,
                String(reason).slice(0, 64),
                String(detail || '').slice(0, 160)
            );
    }

    function decryptClientFrame(src, laneIndex, frameJson) {
        const session = sessions.get(src);
        if (!session) return { ok: false, ignored: true, error: 'no_session' };
        if (!rateAllowed(session)) return { ok: false, error: 'frame_rate_exceeded' };
        if (typeof frameJson !== 'string' || frameJson.length === 0 || frameJson.length > MAX_FRAME_JSON_BYTES) {
            return { ok: false, error: 'invalid_frame_size' };
        }

        let frame;
        try { frame = JSON.parse(frameJson); } catch (_) { return { ok: false, error: 'invalid_frame_json' }; }
        if (!frame || frame.v !== PROTOCOL_VERSION || frame.sid !== session.sessionId || frame.e !== session.epoch) {
            return { ok: false, ignored: true, error: 'session_mismatch' };
        }
        if (frame.l !== laneIndex) return { ok: false, error: 'lane_mismatch' };

        const sequence = parseSequence(frame.q);
        if (sequence === null || sequence < session.c2sStart) return { ok: false, error: 'invalid_sequence' };
        if (!canAcceptSequence(session.c2sReplay, sequence)) return { ok: false, error: 'replay' };

        const iv = strictBase64(frame.i, 12);
        const ciphertextAndTag = strictBase64(frame.c, MAX_CIPHERTEXT_BYTES + AUTH_TAG_BYTES);
        if (!iv || iv.length !== 12 || !ciphertextAndTag || ciphertextAndTag.length <= AUTH_TAG_BYTES) {
            return { ok: false, error: 'invalid_ciphertext' };
        }
        if (!timingSafeBufferEqual(iv, ivFor(session.c2sPrefix, sequence))) return { ok: false, error: 'iv_mismatch' };

        const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - AUTH_TAG_BYTES);
        const tag = ciphertextAndTag.subarray(ciphertextAndTag.length - AUTH_TAG_BYTES);
        const aad = buildAad(session.sessionId, session.epoch, sequence.toString(), laneIndex);

        let plaintext;
        try {
            const decipher = crypto.createDecipheriv('aes-256-gcm', session.c2sKey, iv, { authTagLength: AUTH_TAG_BYTES });
            decipher.setAAD(aad);
            decipher.setAuthTag(tag);
            plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch (_) {
            return { ok: false, error: 'auth_failed' };
        }

        let message;
        try { message = JSON.parse(plaintext.toString('utf8')); } catch (_) { return { ok: false, error: 'invalid_plaintext' }; }
        if (!message || typeof message.t !== 'string' || !/^[a-z0-9_:-]{1,64}$/.test(message.t)) {
            return { ok: false, error: 'invalid_message_type' };
        }
        if (message.b === null || typeof message.b !== 'object') return { ok: false, error: 'invalid_message_body' };

        commitSequence(session.c2sReplay, sequence);
        return {
            ok: true,
            kind: message.t,
            body: message.b,
            meta: { lane: laneIndex + 1, sequence: sequence.toString(), sessionId: session.sessionId, epoch: session.epoch },
        };
    }

    function handleClientFrame(src, laneIndex, frameJson) {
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
        if (!result.ignored) emitViolation(src, result.error, `lane=${laneIndex + 1}`);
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
    // server.lua appends the raw keys before sending this JSON directly to the client.
    registerPrivateExport('wailsHeartbeatKeyRefill', (sourceValue) => {
        const session = sessions.get(Number(sourceValue));
        if (!session) return null;
        const fresh = Array.from({ length: HEARTBEAT_KEY_REFILL_BATCH_SIZE }, () => crypto.randomBytes(32));
        session.heartbeatKeyBatch.push(...fresh);
        return JSON.stringify(fresh.map((k) => k.toString('hex')));
    });
    registerPrivateExport('wailsTransportDestroySession', (sourceValue) => destroySession(Number(sourceValue)));
    registerPrivateExport('wailsTransportHasSession', (sourceValue) => sessions.has(Number(sourceValue)));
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
        deriveKey,
        buildAad,
        ivFor,
        canAcceptSequence,
        commitSequence,
        newSession,
        getOrCreateSession,
        destroySession,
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
    && typeof global.GetCurrentResourceName !== 'function'
) {
    module.exports = WailsTransportV2;
}
