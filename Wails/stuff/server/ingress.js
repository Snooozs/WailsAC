// Server-side Node runtime (FiveM runs server_scripts ending in .js under a built-in Node VM).
// Talks to the Panel's ingress-api: a bare, unauthenticated-looking HTTP auth call — no license
// key, no secret — that the ingress-api resolves to a License purely by this request's source
// IP (set once in the Panel's Server-IP card). Gets back a short-lived session token, which is
// then spent opening a WebSocket — from then on the open socket IS the credential, no
// per-message signing. See Root-CLAUDE.md for the full design and why. Nothing to configure in
// server.cfg beyond wails_ingress_url.
//
// IMPORTANT: exported functions do NOT return their result as a promise for Lua to Await.
// FXServer's Lua<->JS export bridge was confirmed unreliable for anything that settles
// asynchronously across tick boundaries — not just rejections (first found: a rejected promise
// came back to Citizen.Await() as a plain `nil` instead of throwing) but even a *resolved*
// promise: a full trace (auth HTTP round-trip + WebSocket handshake, both genuinely completing
// and logging success on this side) still came back as `nil` in Lua. Root cause unconfirmed
// (can't execute FXServer's runtime directly), but empirically: don't trust the export's return
// value for anything that isn't synchronous.
//
// Fix: exported functions fire the async work and, once it settles, deliver the result via
// `TriggerEvent('wails:internal:result', requestId, json)` — the same event bus Lua resources
// use for everything else (RegisterServerEvent/AddEventHandler), which is the actually
// battle-tested cross-runtime primitive in FXServer, unlike promise-return marshaling. Lua's
// main.lua pairs each call with a requestId and a `promise.new()` it resolves from its own
// `AddEventHandler('wails:internal:result', ...)`, with a timeout fallback. Always resolve the
// TriggerEvent payload with `{ ok: true, ...data }` / `{ ok: false, error }` — Lua checks `.ok`.
//
// Also assumes the Node runtime FiveM embeds has a global `WebSocket` (standard since Node 22,
// available earlier behind a flag). If server startup logs "WebSocket is not defined", this
// runtime is older than that and this file needs a hand-rolled WS client over net/tls instead.

const http = require('http');
const https = require('https');

const ingressUrl = GetConvar('wails_ingress_url', 'http://localhost:3002');
const wsUrl = ingressUrl.replace(/^http/, 'ws');

let socket = null;
let sessionInfo = null; // { serverName, configuration }
const pendingByType = new Map(); // type -> [resolve, ...] (FIFO per type)

/** console.log/error print straight to the FXServer console — unlike anything returned to Lua,
 *  these bypass the Lua<->JS export bridge entirely, so they're the ground truth for what's
 *  actually happening on this side, independent of whatever main.lua ends up seeing. */
function log(...args) {
    console.log('[Wails/ingress.js]', ...args);
}

process.on('unhandledRejection', (err) => log('UNHANDLED REJECTION:', err && err.stack || err));
process.on('uncaughtException', (err) => log('UNCAUGHT EXCEPTION:', err && err.stack || err));

/** Guarantees a promise settles within `ms`, so a hang anywhere downstream (e.g. a WebSocket that
 *  never opens) turns into a clear, visible rejection instead of leaving main.lua's
 *  Citizen.Await() waiting on something that never resolves. */
function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label}_timeout after ${ms}ms`)), ms);
        promise.then(
            (v) => { clearTimeout(timer); resolve(v); },
            (e) => { clearTimeout(timer); reject(e); }
        );
    });
}

/** Wraps a promise-returning function so it always resolves — see file header. */
function safe(promise) {
    return promise.then(
        (data) => ({ ok: true, ...(data && typeof data === 'object' ? data : { data }) }),
        (err) => ({ ok: false, error: (err && err.message) || String(err) })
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
            { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
            (res) => {
                let raw = '';
                res.on('data', (chunk) => { raw += chunk; });
                res.on('end', () => {
                    log('auth: response', res.statusCode, raw);
                    let parsed = null;
                    try { parsed = JSON.parse(raw); } catch (e) { /* leave null */ }

                    if (res.statusCode >= 200 && res.statusCode < 300 && parsed) {
                        resolve(parsed);
                    } else {
                        const detail = parsed && parsed.error ? parsed.error : raw;
                        const ipHint = parsed && parsed.callerIp
                            ? ` (this server's IP: ${parsed.callerIp} — set it on the license in the Panel)`
                            : '';
                        reject(new Error(`auth failed: ${detail}${ipHint}`));
                    }
                });
            }
        );
        req.on('error', (err) => { log('auth: request error', err); reject(err); });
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

function settlePending(type, ok, value) {
    const queue = pendingByType.get(type);
    if (!queue || queue.length === 0) return;
    const resolve = queue.shift();
    resolve(ok ? { data: value } : Promise.reject(new Error(value)));
}

/**
 * Full session bootstrap: HTTP auth (IP-pinned) -> WebSocket connect with the returned
 * session token. Resolves with { serverName, configuration, latestVersion } once connected, or
 * rejects — wrapped by safe() before being exported. Call again to reconnect after a drop.
 */
function connect(version) {
    return authRequest(version).then((auth) => {
        log('auth ok, session token acquired, opening websocket', `${wsUrl}/ws?sessionToken=...`);
        return new Promise((resolve, reject) => {
            let ws;
            try {
                ws = new WebSocket(`${wsUrl}/ws?sessionToken=${auth.sessionToken}`);
            } catch (err) {
                log('failed to construct WebSocket (global WebSocket may not exist on this Node runtime):', err);
                reject(err);
                return;
            }

            const onFirstMessage = (event) => {
                log('websocket: first message', event.data);
                let message;
                try { message = JSON.parse(event.data); } catch (e) {
                    reject(new Error(`first message not JSON: ${event.data}`));
                    return;
                }
                if (message.type !== 'connected') {
                    reject(new Error(`unexpected first message: ${message.type}`));
                    return;
                }
                sessionInfo = { serverName: message.serverName, configuration: message.configuration };
                socket = ws;
                resolve({ serverName: sessionInfo.serverName, configuration: sessionInfo.configuration, latestVersion: auth.latestVersion });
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
                    // Not a reply to anything we sent — a server-initiated push (e.g. WebRTC
                    // signaling: browser -> FiveM). Forward into Lua the same way results are
                    // delivered (TriggerEvent, since the export-return bridge is unreliable —
                    // see file header), just without a requestId since nothing here is awaiting
                    // a specific reply. Lua listens via AddEventHandler('wails:push:<type>', ...).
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

/** Fires `promise`'s eventual outcome back to Lua over the event bus instead of via the
 *  export's return value — see file header for why. `requestId` is whatever Lua passed in;
 *  it's just echoed back so main.lua's awaitResult() can match the reply to the right waiter. */
function deliver(requestId, promise) {
    safe(promise).then((result) => {
        log('delivering result for', requestId, JSON.stringify(result));
        TriggerEvent('wails:internal:result', requestId, JSON.stringify(result));
    });
}

exports('wailsConnect', (version, requestId) => deliver(requestId, withTimeout(connect(version), 10000, 'connect')));
exports('wailsIsConnected', () => socket !== null && socket.readyState === 1);
exports('wailsHeartbeat', (isOnline, playerCount, maxSlots, version, requestId) =>
    deliver(requestId, withTimeout(send('heartbeat', { isOnline, playerCount, maxSlots, version }), 10000, 'heartbeat'))
);
exports('wailsSyncPlayers', (playersJson, requestId) => deliver(requestId, withTimeout(send('players', { players: JSON.parse(playersJson) }), 10000, 'players')));
exports('wailsSyncLiveState', (playersJson, requestId) => deliver(requestId, withTimeout(send('playerState', { players: JSON.parse(playersJson) }), 10000, 'playerState')));
exports('wailsSyncWebrtcEvent', (eventJson, requestId) => deliver(requestId, withTimeout(send('webrtcClientEvent', JSON.parse(eventJson)), 10000, 'webrtcClientEvent')));
exports('wailsReportBan', (banJson, requestId) => deliver(requestId, withTimeout(send('ban', JSON.parse(banJson)), 10000, 'ban')));
exports('wailsFetchBans', (requestId) => deliver(requestId, withTimeout(send('getBans'), 10000, 'getBans')));
exports('wailsReportLogs', (logsJson, requestId) => deliver(requestId, withTimeout(send('logs', { logs: JSON.parse(logsJson) }), 10000, 'logs')));
exports('wailsBlacklist', (reason, requestId) => deliver(requestId, withTimeout(send('blacklist', { reason }), 10000, 'blacklist')));
