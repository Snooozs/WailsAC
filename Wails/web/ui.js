// === WAILS SECURE TRANSPORT (browser) START ===
// Merged from the former web/secure-transport.js 2026-07-22 - was a separate file only so it
// could be loaded via its own <script> tag before ui.js (see the paragraph below for why load
// order matters). Runs first in this single file for the same reason. Kept as its own
// self-contained IIFE, no shared scope with the GameView/WebRTC/evidence code below it, so
// scripts/test-secure-transport.mjs can still sandbox-execute JUST this block in isolation -
// the rest of this file needs a real DOM/WebGL/MediaRecorder/RTCPeerConnection, which the
// minimal fake-browser test harness deliberately does not provide.
// Wails transport v2 browser half. Loaded before ui.js so its NUI message listener and WebCrypto
// queue exist before client.lua receives wails:init. The raw bootstrap secret is imported into
// non-extractable CryptoKeys and the temporary byte array is cleared immediately afterwards.
(function () {
  'use strict';

  const PROTOCOL_VERSION = 2;
  const MAX_UINT64 = (1n << 64n) - 1n;
  const REPLAY_BITS = 64n;
  const REPLAY_MASK = (1n << REPLAY_BITS) - 1n;
  const MAX_FRAME_JSON_BYTES = 192 * 1024;
  const MAX_CIPHERTEXT_BYTES = 128 * 1024;
  const MAX_PLAINTEXT_BYTES = 120 * 1024;
  const MAX_QUEUED_CONTROL_FRAMES = 128;
  const SEND_QUEUE_LIMITS = { critical: 64, normal: 256, bulk: 512 };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const browserCapabilityBytes = new Uint8Array(32);
  crypto.getRandomValues(browserCapabilityBytes);
  const browserCapability = Array.from(browserCapabilityBytes, (value) => value.toString(16).padStart(2, '0')).join('');
  browserCapabilityBytes.fill(0);

  let session = null;
  let generation = 0;
  let controlQueue = Promise.resolve();
  let controlQueueDepth = 0;
  const sendQueues = { critical: [], normal: [], bulk: [] };
  let sendPumpRunning = false;
  let transportClosing = false;
  let lastStatusAt = 0;
  let lastStatusSession = '';

  function publishGameplayProofConfig(enabled) {
    if (typeof enabled !== 'boolean') return;
    window.__wailsGameplayProofEnabled = enabled;
    window.dispatchEvent(new CustomEvent('wails:gameplay-proof-config', { detail: enabled }));
  }

  // The NUI half of the server's single DEV switch, delivered in the same authenticated init
  // envelope. EVIDENCE_DEBUG used to be a hardcoded constant here, which meant NUI diagnostics were
  // either permanently on for every customer or needed a rebuild to see.
  function publishDevModeConfig(enabled) {
    if (typeof enabled !== 'boolean') return;
    window.__wailsDevMode = enabled;
    window.dispatchEvent(new CustomEvent('wails:dev-mode-config', { detail: enabled }));
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
    }
    return btoa(binary);
  }

  function base64ToBytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function hexToBytes(value) {
    if (typeof value !== 'string' || value.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(value)) throw new Error('invalid_hex');
    const bytes = new Uint8Array(value.length / 2);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  function parseSequence(value) {
    if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) throw new Error('invalid_sequence');
    const sequence = BigInt(value);
    if (sequence < 0n || sequence > MAX_UINT64) throw new Error('invalid_sequence');
    return sequence;
  }

  function ivFor(prefix, sequence) {
    const iv = new Uint8Array(12);
    iv.set(prefix, 0);
    const view = new DataView(iv.buffer);
    view.setBigUint64(4, sequence, false);
    return iv;
  }

  function buildAad(sessionId, epoch, sequence, laneIndex) {
    return encoder.encode(`${PROTOCOL_VERSION}|${sessionId}|${epoch}|${sequence}|${laneIndex}`);
  }

  function canAccept(replay, sequence) {
    if (sequence > replay.max) return true;
    const distance = replay.max - sequence;
    return distance < REPLAY_BITS && (replay.bitmap & (1n << distance)) === 0n;
  }

  function commit(replay, sequence) {
    if (sequence > replay.max) {
      const shift = sequence - replay.max;
      replay.bitmap = shift >= REPLAY_BITS ? 1n : ((replay.bitmap << shift) | 1n) & REPLAY_MASK;
      replay.max = sequence;
    } else {
      replay.bitmap |= 1n << (replay.max - sequence);
    }
  }

  async function nuiCallback(name, body) {
    const response = await fetch(`https://${GetParentResourceName()}/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ ...(body || {}), browserCapability }),
    });
    if (!response.ok) throw new Error(`${name}_http_${response.status}`);
    const result = await response.json().catch(() => ({}));
    if (result && result.success === false) throw new Error(result.error || `${name}_rejected`);
    return result;
  }

  function reportStatus(code, detail, identity) {
    const statusSession = identity || session;
    const sessionId = statusSession && (
      typeof statusSession.sessionId === 'string' ? statusSession.sessionId : statusSession.id
    );
    const epoch = statusSession && statusSession.epoch;
    if (typeof sessionId !== 'string' || !Number.isSafeInteger(epoch) || epoch < 1) return;
    const statusSessionKey = sessionId + ':' + epoch;
    const now = Date.now();
    if (statusSessionKey === lastStatusSession && now - lastStatusAt < 2000) return;
    lastStatusAt = now;
    lastStatusSession = statusSessionKey;
    nuiCallback('secure_transport_status', {
      code: String(code).slice(0, 64),
      detail: String(detail || '').slice(0, 160),
      sessionId,
      epoch,
    }).catch(() => {});
  }

  function randomHex(byteLength) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    const value = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    bytes.fill(0);
    return value;
  }

  async function sha256Hex(value) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function persistentStorageIdentifier() {
    const key = '__WAILS_NUI_DEVICE_ID';
    let value = '';
    try {
      value = localStorage.getItem(key) || '';
    } catch {}
    if (!/^sid:[0-9a-f]{64}$/.test(value)) {
      value = `sid:${randomHex(32)}`;
      try {
        localStorage.setItem(key, value);
      } catch {}
    }
    return value;
  }

  async function browserFingerprint() {
    let webglVendor = '';
    let webglRenderer = '';
    try {
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl');
        const extension = gl && gl.getExtension('WEBGL_debug_renderer_info');
        if (gl && extension) {
          webglVendor = String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL) || '');
          webglRenderer = String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) || '');
        }
      }
    } catch {}

    let storageQuota = 0;
    try {
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        const estimate = await navigator.storage.estimate();
        storageQuota = Number.isFinite(estimate.quota) ? Math.round(estimate.quota / (1024 * 1024)) : 0;
      }
    } catch {}

    let audioSampleRate = 0;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        const context = new AudioContextClass();
        audioSampleRate = Number(context.sampleRate) || 0;
        await context.close();
      }
    } catch {}

    let timezone = '';
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {}

    const screenInfo = typeof screen === 'object' && screen
      ? [screen.width || 0, screen.height || 0, screen.colorDepth || 0]
      : [0, 0, 0];
    const features = [
      webglVendor,
      webglRenderer,
      navigator.hardwareConcurrency || 0,
      navigator.deviceMemory || 0,
      ...screenInfo,
      window.devicePixelRatio || 0,
      navigator.language || '',
      timezone,
      new Date().getTimezoneOffset(),
      audioSampleRate,
      storageQuota,
    ];
    return `fid:${await sha256Hex(JSON.stringify(features))}`;
  }

  async function reportSupplementaryIdentifiers() {
    await nuiCallback('identifier_fingerprint', {
      fingerprint: await browserFingerprint(),
      storageId: persistentStorageIdentifier(),
      kvpSeed: `sid2:${randomHex(32)}`,
    });
  }

  async function deriveDirectionKey(baseKey, salt, direction, usages) {
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(`wails-transport-v2:${direction}`) },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      usages,
    );
  }

  function validateLanes(lanes) {
    return Array.isArray(lanes)
      && lanes.length === 3
      && lanes.every((name, index) => typeof name === 'string' && name.length === [32, 48, 64][index]);
  }

  async function initialize(configJson) {
    const config = typeof configJson === 'string' ? JSON.parse(configJson) : configJson;
    if (!config || config.protocolVersion !== PROTOCOL_VERSION) throw new Error('protocol_version');
    if (typeof config.sessionId !== 'string' || config.sessionId.length !== 32) throw new Error('session_id');
    if (!Number.isSafeInteger(config.epoch) || config.epoch <= 0) throw new Error('epoch');
    if (!validateLanes(config.c2sLanes) || !validateLanes(config.s2cLanes)) throw new Error('lanes');

    // Re-sending the same bootstrap must never reset the sequence counter: that would reuse an
    // AES-GCM nonce. requestInit is allowed to recover delivery, not rotate client-owned state.
    if (session && session.id === config.sessionId && session.epoch === config.epoch) {
      await nuiCallback('secure_transport_ready', { sessionId: session.id, epoch: session.epoch });
      reportSupplementaryIdentifiers().catch(() => {});
      return;
    }

    const rawSecret = base64ToBytes(config.secretBase64);
    if (rawSecret.length !== 32) throw new Error('secret_length');
    const salt = hexToBytes(config.sessionId);
    let c2sKey;
    let s2cKey;
    try {
      const baseKey = await crypto.subtle.importKey('raw', rawSecret, 'HKDF', false, ['deriveKey']);
      [c2sKey, s2cKey] = await Promise.all([
        deriveDirectionKey(baseKey, salt, 'c2s', ['encrypt']),
        deriveDirectionKey(baseKey, salt, 's2c', ['decrypt']),
      ]);
    } finally {
      rawSecret.fill(0);
    }

    const c2sPrefix = base64ToBytes(config.c2sIvPrefixBase64);
    const s2cPrefix = base64ToBytes(config.s2cIvPrefixBase64);
    if (c2sPrefix.length !== 4 || s2cPrefix.length !== 4) throw new Error('iv_prefix');
    const c2sNext = parseSequence(config.c2sStartSequence);
    const s2cStart = parseSequence(config.s2cStartSequence);

    generation += 1;
    session = {
      generation,
      id: config.sessionId,
      epoch: config.epoch,
      c2sKey,
      s2cKey,
      c2sPrefix,
      s2cPrefix,
      c2sNext,
      c2sLanes: config.c2sLanes.slice(),
      s2cLanes: config.s2cLanes.slice(),
      s2cReplay: { max: s2cStart - 1n, bitmap: 0n },
    };

    await nuiCallback('secure_transport_ready', { sessionId: session.id, epoch: session.epoch });
    reportSupplementaryIdentifiers().catch(() => {});
    // Lua can enqueue its first protected status immediately after posting the init message, while
    // CEF is still deriving the WebCrypto keys above. Resume any bounded pre-init sends only after
    // the browser session and its Lua readiness acknowledgement both exist.
    pumpSends();
  }

  function paddedMessage(kind, body) {
    const message = { t: kind, b: body, p: '' };
    let encoded = JSON.stringify(message);
    if (encoded.length > 2048) return encoder.encode(encoded);
    const buckets = [384, 768, 1536, 3072, 6144, 12288, 24576];
    const target = buckets.find((size) => size >= encoded.length + 32)
      || Math.ceil((encoded.length + 32) / 1024) * 1024;
    const needed = Math.max(0, target - encoded.length - 2);
    if (needed > 0) {
      const random = new Uint8Array(Math.ceil(needed * 0.75) + 2);
      for (let offset = 0; offset < random.length; offset += 65536) {
        crypto.getRandomValues(random.subarray(offset, Math.min(offset + 65536, random.length)));
      }
      message.p = bytesToBase64(random).slice(0, needed);
      random.fill(0);
      encoded = JSON.stringify(message);
    }
    return encoder.encode(encoded);
  }

  async function sendEncrypted(data) {
    if (transportClosing) throw new Error('transport_closing');
    const active = session;
    if (!active) throw new Error('not_initialized');
    if (!data
      || data.sessionId !== active.id
      || data.epoch !== active.epoch
    ) {
      throw new Error('stale_send_session');
    }
    if (typeof data.messageType !== 'string' || !/^[a-z0-9_:-]{1,64}$/.test(data.messageType)) {
      throw new Error('invalid_message_type');
    }
    if (data.payload === null || typeof data.payload !== 'object') throw new Error('invalid_payload');

    let laneIndex;
    if (Number.isInteger(data.lane) && data.lane >= 1 && data.lane <= active.c2sLanes.length) {
      laneIndex = data.lane - 1;
    } else {
      const random = new Uint8Array(1);
      crypto.getRandomValues(random);
      laneIndex = random[0] % active.c2sLanes.length;
    }

    const sequence = active.c2sNext;
    if (sequence > MAX_UINT64) throw new Error('sequence_exhausted');
    active.c2sNext += 1n;
    const iv = ivFor(active.c2sPrefix, sequence);
    const aad = buildAad(active.id, active.epoch, sequence.toString(), laneIndex);
    const plaintext = paddedMessage(data.messageType, data.payload);
    if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) throw new Error('plaintext_too_large');
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      active.c2sKey,
      plaintext,
    ));
    if (ciphertext.byteLength > MAX_CIPHERTEXT_BYTES) throw new Error('ciphertext_too_large');
    if (!session || session.generation !== active.generation) throw new Error('session_rotated');

    const frameJson = JSON.stringify({
      v: PROTOCOL_VERSION,
      sid: active.id,
      e: active.epoch,
      q: sequence.toString(),
      l: laneIndex,
      i: bytesToBase64(iv),
      c: bytesToBase64(ciphertext),
    });
    if (frameJson.length > MAX_FRAME_JSON_BYTES) throw new Error('frame_too_large');
    await nuiCallback('secure_transport_packet', {
      sessionId: active.id,
      eventName: active.c2sLanes[laneIndex],
      frameJson,
      delivery: data.delivery === 'latent' ? 'latent' : 'reliable',
    });
  }

  async function decryptControl(data) {
    const active = session;
    if (!active || !data || !Number.isInteger(data.lane) || data.lane < 1 || data.lane > active.s2cLanes.length) {
      throw new Error('invalid_control_route');
    }
    if (typeof data.frameJson !== 'string' || data.frameJson.length > MAX_FRAME_JSON_BYTES) {
      throw new Error('control_frame_size');
    }
    const laneIndex = data.lane - 1;
    const frame = JSON.parse(data.frameJson);
    if (!frame
      || typeof frame !== 'object'
      || Array.isArray(frame)
      || Object.keys(frame).sort().join(',') !== 'c,e,i,l,q,sid,v'
      || frame.v !== PROTOCOL_VERSION
      || frame.sid !== active.id
      || frame.e !== active.epoch
      || frame.l !== laneIndex
      || typeof frame.i !== 'string'
      || !/^[A-Za-z0-9+/]{16}$/.test(frame.i)
      || typeof frame.c !== 'string'
      || frame.c.length > Math.ceil(MAX_CIPHERTEXT_BYTES / 3) * 4
      || frame.c.length % 4 !== 0
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(frame.c)
    ) {
      throw new Error('control_session_mismatch');
    }
    const sequence = parseSequence(frame.q);
    if (!canAccept(active.s2cReplay, sequence)) throw new Error('control_replay');
    const iv = base64ToBytes(frame.i);
    const expectedIv = ivFor(active.s2cPrefix, sequence);
    if (iv.length !== expectedIv.length || !iv.every((value, index) => value === expectedIv[index])) throw new Error('control_iv');
    const ciphertext = base64ToBytes(frame.c);
    if (ciphertext.byteLength > MAX_CIPHERTEXT_BYTES) throw new Error('control_ciphertext_size');
    const aad = buildAad(active.id, active.epoch, sequence.toString(), laneIndex);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      active.s2cKey,
      ciphertext,
    );
    if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) throw new Error('control_plaintext_size');
    const message = JSON.parse(decoder.decode(plaintext));
    if (!message
      || typeof message !== 'object'
      || Array.isArray(message)
      || Object.keys(message).sort().join(',') !== 'b,p,t'
      || typeof message.t !== 'string'
      || !/^[a-z0-9_:-]{1,64}$/.test(message.t)
      || message.b === null
      || typeof message.b !== 'object'
      || typeof message.p !== 'string'
    ) {
      throw new Error('control_plaintext');
    }
    await nuiCallback('secure_transport_control', {
      sessionId: active.id,
      lane: data.lane,
      messageType: message.t,
      payload: message.b,
    });
    commit(active.s2cReplay, sequence);
  }

  function enqueueControl(operation, statusCode) {
    if (controlQueueDepth >= MAX_QUEUED_CONTROL_FRAMES) {
      reportStatus('control_queue_overflow', statusCode);
      return;
    }
    controlQueueDepth += 1;
    controlQueue = controlQueue
      .then(operation)
      .catch((error) => reportStatus(statusCode, error && error.message ? error.message : String(error)))
      .then(() => {
        controlQueueDepth -= 1;
      });
  }

  function completeQueuedSend(data, success, error) {
    if (!data
      || typeof data.receiptId !== 'string'
      || !/^[0-9a-f]{32}$/.test(data.receiptId)
    ) return;
    window.dispatchEvent(new CustomEvent('wails:secure-transport-send-complete', {
      detail: {
        receiptId: data.receiptId,
        success: success === true,
        error: String(error || '').slice(0, 96),
      },
    }));
  }

  function enqueueSend(data) {
    if (transportClosing) {
      completeQueuedSend(data, false, 'transport_closing');
      return;
    }
    const priority = data && data.priority === 'critical'
      ? 'critical'
      : data && data.priority === 'bulk'
        ? 'bulk'
        : 'normal';
    let payloadBytes = MAX_PLAINTEXT_BYTES + 1;
    try {
      payloadBytes = encoder.encode(JSON.stringify(data && data.payload)).byteLength;
    } catch {}
    if (payloadBytes > (96 * 1024) || sendQueues[priority].length >= SEND_QUEUE_LIMITS[priority]) {
      reportStatus('send_queue_overflow', priority, data);
      completeQueuedSend(data, false, 'send_queue_overflow');
      return;
    }
    sendQueues[priority].push(data);
    pumpSends();
  }

  function stopQueuedTransportWork() {
    if (transportClosing) return;
    transportClosing = true;
    for (const priority of ['critical', 'normal', 'bulk']) {
      const queued = sendQueues[priority].splice(0, sendQueues[priority].length);
      for (const data of queued) completeQueuedSend(data, false, 'transport_closing');
    }
    window.dispatchEvent(new CustomEvent('wails:secure-transport-stopped'));
  }

  window.addEventListener('pagehide', stopQueuedTransportWork, { once: true });
  window.addEventListener('beforeunload', stopQueuedTransportWork, { once: true });

  async function pumpSends() {
    if (sendPumpRunning) return;
    sendPumpRunning = true;
    try {
      while (sendQueues.critical.length || sendQueues.normal.length || sendQueues.bulk.length) {
        // SendNUIMessage ordering is not guaranteed across the Lua->CEF startup boundary. Keep an
        // early send in the existing bounded priority queue until initialize() installs the matching
        // CryptoKey session; the server-owned bootstrap deadline still fails closed if init never
        // arrives. Dequeuing first used to turn this harmless race into send_failed(not_initialized).
        await controlQueue;
        if (!session) return;
        const data = sendQueues.critical.shift() || sendQueues.normal.shift() || sendQueues.bulk.shift();
        try {
          await sendEncrypted(data);
          completeQueuedSend(data, true);
        } catch (error) {
          const errorMessage = error && error.message ? error.message : String(error);
          // A queued old-session send is expected during an atomic rotation. Reject it and notify
          // its receipt owner, but never turn that harmless stale work item into a protocol fault
          // against the newly-installed session.
          if (errorMessage !== 'stale_send_session' && errorMessage !== 'session_rotated') {
            reportStatus('send_failed', errorMessage, data);
          }
          completeQueuedSend(data, false, errorMessage);
        }
      }
    } finally {
      sendPumpRunning = false;
      if (session && (sendQueues.critical.length || sendQueues.normal.length || sendQueues.bulk.length)) {
        pumpSends();
      }
    }
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message
      || typeof message.type !== 'string'
      || message.browserCapability !== browserCapability
    ) return;
    if (message.type === 'secure_transport_capability_challenge') {
      const challenge = message.data && message.data.challenge;
      if (typeof challenge !== 'string') return;
      nuiCallback('secure_transport_browser_confirm', { challenge }).catch((error) => {
        reportStatus('browser_confirm_failed', error && error.message ? error.message : String(error));
        setTimeout(() => announceBrowserReady(), 250);
      });
    } else if (message.type === 'secure_transport_init') {
      publishGameplayProofConfig(message.data && message.data.gameplayProofEnabled);
      publishDevModeConfig(message.data && message.data.devMode);
      enqueueControl(() => initialize(message.data && message.data.configJson), 'init_failed');
    } else if (message.type === 'secure_transport_send') {
      enqueueSend(message.data);
    } else if (message.type === 'secure_transport_control') {
      enqueueControl(() => decryptControl(message.data), 'control_failed');
    } else if (message.type === 'secure_transport_liveness_challenge') {
      // Plain echo, no crypto: this channel intentionally carries no secrets (see client.lua's
      // comment above HEARTBEAT_KEY_REFILL_EVENT). It only proves the postMessage listener and the
      // NUI callback fetch route are both still alive in this exact document; client.lua is the
      // one that judges freshness/session binding on the way back in.
      const nonce = message.data && message.data.nonce;
      if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 128) return;
      nuiCallback('secure_transport_liveness_confirm', { nonce }).catch(() => {});
    }
  });

  // Lua may receive wails:init before this page has installed the listener above. Announce the
  // actual readiness point so client.lua can post (or re-post after a NUI reload) the cached config.
  // A NUI page can also finish loading a fraction before Lua has registered the callback, so retry
  // a bounded number of times instead of silently leaving the transport uninitialised forever.
  function announceBrowserReady(attempt = 0) {
    nuiCallback('secure_transport_browser_ready', {}).catch((error) => {
      if (attempt >= 240) {
        reportStatus('browser_ready_failed', error && error.message ? error.message : String(error));
        return;
      }
      setTimeout(() => announceBrowserReady(attempt + 1), 250);
    });
  }
  announceBrowserReady();
})();

// === WAILS SECURE TRANSPORT (browser) END ===

// === WAILS PRIVATE ADMIN MESSAGE (browser) START ===
// A Multistream message is already bound to one exact live connection by the Panel and FXServer.
// This final local-only layer renders the supplied Figma card in that player's NUI. Messages are
// queued with a hard cap so repeated staff actions cannot create an unbounded browser backlog.
(function () {
  'use strict';

  const DESIGN_WIDTH = 1920;
  const ENTER_MS = 700;
  const DISPLAY_MS = 3000;
  const EXIT_MS = 520;
  const MAX_QUEUE = 8;
  const MESSAGE_CSS = `
@keyframes wam-enter {
  0% { opacity: 0; transform: translateY(-178px) scale(.985); filter: blur(1.5px); }
  72% { opacity: 1; transform: translateY(4px) scale(1); filter: blur(0); }
  100% { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); }
}
@keyframes wam-exit {
  0% { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); }
  100% { opacity: 0; transform: translateY(-178px) scale(.985); filter: blur(1px); }
}

#wails-admin-message-stage {
  position: fixed; left: 0; top: 0; width: 1920px; height: 220px;
  pointer-events: none; z-index: 2147483001; transform-origin: 0 0;
}
#wails-admin-message-stage * { box-sizing: border-box; }

.wam {
  position: absolute; top: 33px; left: 0; right: 0; margin: 0 auto;
  width: 305px; height: 112px; opacity: 0;
  transform: translateY(-178px) scale(.985); transform-origin: 50% 0;
  will-change: transform, opacity, filter;
  font-family: "Gilroy", "Segoe UI Semibold", "Segoe UI", Tahoma, Arial, sans-serif;
  font-weight: 700; text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased;
}
.wam--entering { animation: wam-enter 700ms cubic-bezier(.16, 1, .3, 1) forwards; }
.wam--visible { opacity: 1; transform: translateY(0) scale(1); filter: none; }
.wam--leaving { animation: wam-exit 520ms cubic-bezier(.4, 0, .8, .2) forwards; }

.wam__surface {
  position: absolute; inset: 0; overflow: hidden; border-radius: 6px;
  border: 1px solid rgba(255, 96, 96, .035);
  background: radial-gradient(closest-side at 50% 47%,
    rgba(1, 0, 0, .98) 0%, rgba(14, 0, 0, .985) 58%, rgba(42, 0, 0, .99) 100%);
  box-shadow: 0 9px 24px rgba(16, 0, 0, .24), inset 0 1px 0 rgba(255, 255, 255, .018);
}
.wam__logo {
  position: absolute; z-index: 1; top: -18px; left: 79px; width: 146px; height: 146px;
  object-fit: contain; opacity: .82;
  filter: saturate(1.12) brightness(1.25) contrast(1.08);
}
.wam__title, .wam__sender, .wam__message, .wam__disclaimer {
  position: absolute; z-index: 2; margin: 0; width: 100%; text-align: center;
}
.wam__title {
  top: 6px; color: rgba(156, 0, 0, .8); font-size: 12px; line-height: 12px;
}
.wam__sender {
  top: 30px; padding: 0 6px; overflow: hidden; color: #999; font-size: 12px;
  line-height: 13px; white-space: nowrap; text-overflow: ellipsis;
}
.wam__message {
  top: 62px; left: 14px; width: 277px; height: 30px; overflow: hidden;
  display: flex; align-items: center; justify-content: center; color: #999;
  font-size: 12px; line-height: 13px; overflow-wrap: anywhere;
}
.wam__message[data-long="1"] { font-size: 10px; line-height: 10px; }
.wam__disclaimer {
  top: 97px; color: rgba(81, 81, 81, .3); font-size: 8px; line-height: 8px;
}

@media (prefers-reduced-motion: reduce) {
  .wam--entering, .wam--leaving { animation-duration: 1ms; }
}
`;

  let stage = null;
  let card = null;
  let logoEl = null;
  let senderEl = null;
  let messageEl = null;
  let playing = false;
  const queue = [];

  function wait(ms) {
    return new Promise((resolve) => setTimeout(() => requestAnimationFrame(resolve), ms));
  }

  function applyScale() {
    if (!stage) return;
    let scale = (window.innerWidth || DESIGN_WIDTH) / DESIGN_WIDTH;
    if (!isFinite(scale) || scale <= 0) scale = 1;
    stage.style.zoom = String(scale);
  }

  function build() {
    if (stage || !document.body) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(MESSAGE_CSS);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } catch (err) {
      return;
    }

    stage = document.createElement('div');
    stage.id = 'wails-admin-message-stage';
    stage.setAttribute('aria-live', 'polite');

    card = document.createElement('section');
    card.className = 'wam';

    const surface = document.createElement('div');
    surface.className = 'wam__surface';

    logoEl = document.createElement('img');
    logoEl.className = 'wam__logo';
    logoEl.alt = '';
    const sessionLogo = document.querySelector('.wst__logo');
    if (sessionLogo && typeof sessionLogo.src === 'string') logoEl.src = sessionLogo.src;

    const title = document.createElement('p');
    title.className = 'wam__title';
    title.textContent = 'WAILS ANTICHEAT';

    senderEl = document.createElement('p');
    senderEl.className = 'wam__sender';

    messageEl = document.createElement('p');
    messageEl.className = 'wam__message';

    const disclaimer = document.createElement('p');
    disclaimer.className = 'wam__disclaimer';
    disclaimer.textContent = 'This Message has not been sent by Wails';

    card.appendChild(surface);
    card.appendChild(logoEl);
    card.appendChild(title);
    card.appendChild(senderEl);
    card.appendChild(messageEl);
    card.appendChild(disclaimer);
    stage.appendChild(card);
    document.body.appendChild(stage);

    applyScale();
    window.addEventListener('resize', applyScale);
    // Other DOMContentLoaded listeners in this same bundled file build the join toast/logo after
    // this block. One frame of deferral lets an unusually early queued message reuse that logo.
    requestAnimationFrame(showNext);
  }

  function normalizedSender(value) {
    const trimmed = value.trim();
    if (trimmed.length <= 12) return trimmed;
    return trimmed.slice(0, 10) + '..';
  }

  async function showNext() {
    if (playing || !card || queue.length === 0) return;
    playing = true;
    const next = queue.shift();

    // The join toast owns the bundled/optionally remote-themed logo. Resolve it only when a
    // message is shown because this block is intentionally loaded before the join-toast block.
    const sessionLogo = document.querySelector('.wst__logo');
    if (logoEl && sessionLogo && typeof sessionLogo.src === 'string') {
      logoEl.src = sessionLogo.src;
    }

    senderEl.textContent = `Server Admin (${normalizedSender(next.sender)}) has sent you a Message`;
    messageEl.textContent = next.message;
    messageEl.dataset.long = next.message.length > 56 ? '1' : '0';

    card.className = 'wam';
    void card.offsetWidth;
    card.className = 'wam wam--entering';
    await wait(ENTER_MS);
    card.className = 'wam wam--visible';
    await wait(DISPLAY_MS);
    card.className = 'wam wam--leaving';
    await wait(EXIT_MS);
    card.className = 'wam';
    playing = false;
    showNext();
  }

  function enqueue(sender, text) {
    const cleanSender = sender.trim();
    const cleanText = text.trim();
    if (!cleanSender || !cleanText || cleanSender.length > 64 || cleanText.length > 300) return;
    if (/[\u0000-\u001f\u007f]/.test(cleanSender) || /[\u0000-\u001f\u007f]/.test(cleanText)) return;
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push({ sender: cleanSender, message: cleanText });
    showNext();
  }

  function boot() {
    build();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.type !== 'wails_admin_message') return;
    if (typeof message.sender !== 'string' || typeof message.message !== 'string') return;
    enqueue(message.sender, message.message);
  });
})();
// === WAILS PRIVATE ADMIN MESSAGE (browser) END ===

// === WAILS BAN/KICK NOTIFY (browser) START ===
// FXServer already selected this local player through the live Wails.Bypass ACE before the
// encrypted control payload reached the client. This final layer is cosmetic only and keeps a
// bounded queue so simultaneous enforcement actions cannot grow browser memory without limit.
(function () {
  'use strict';

  const DESIGN_WIDTH = 1920;
  const DESIGN_HEIGHT = 1080;
  const ENTER_MS = 620;
  const DISPLAY_MS = 3000;
  const EXIT_MS = 460;
  const MAX_QUEUE = 8;
  const NOTIFY_CSS = `
@keyframes wbn-enter {
  0% { opacity: 0; transform: translateX(410px) scale(.985); filter: blur(1.5px); }
  76% { opacity: 1; transform: translateX(-5px) scale(1); filter: blur(0); }
  100% { opacity: 1; transform: translateX(0) scale(1); filter: blur(0); }
}
@keyframes wbn-exit {
  0% { opacity: 1; transform: translateX(0) scale(1); filter: blur(0); }
  100% { opacity: 0; transform: translateX(410px) scale(.985); filter: blur(1px); }
}

#wails-ban-notify-stage {
  position: fixed; right: 0; bottom: 0; width: 1920px; height: 1080px;
  pointer-events: none; z-index: 2147483002; transform-origin: 100% 100%;
}
#wails-ban-notify-stage * { box-sizing: border-box; }

.wbn {
  position: absolute; top: 899px; left: 1554px; width: 349px; height: 123px;
  opacity: 0; transform: translateX(410px) scale(.985); transform-origin: 100% 50%;
  will-change: transform, opacity, filter;
  font-family: "Gilroy", "Segoe UI Semibold", "Segoe UI", Tahoma, Arial, sans-serif;
  font-weight: 700; text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased;
}
.wbn--entering { animation: wbn-enter 620ms cubic-bezier(.16, 1, .3, 1) forwards; }
.wbn--visible { opacity: 1; transform: translateX(0) scale(1); filter: none; }
.wbn--leaving { animation: wbn-exit 460ms cubic-bezier(.4, 0, .8, .2) forwards; }

.wbn__surface {
  position: absolute; top: 17px; left: 11px; width: 338px; height: 89px;
  overflow: hidden; border: 1px solid rgba(255, 84, 84, .025); border-radius: 3px;
  background: radial-gradient(closest-side at 52% 52%,
    rgba(20, 0, 0, .99) 0%, rgba(25, 0, 0, .99) 52%, rgba(32, 0, 0, .995) 100%);
  box-shadow: 0 8px 20px rgba(8, 0, 0, .22), inset 0 1px 0 rgba(255, 255, 255, .012);
}
.wbn__logo {
  position: absolute; z-index: 1; top: 0; left: 0; width: 123px; height: 123px;
  object-fit: contain;
}
.wbn__title, .wbn__event, .wbn__reason, .wbn__date {
  position: absolute; z-index: 2; margin: 0; line-height: 1; white-space: nowrap;
}
.wbn__title {
  top: 26px; left: 124px; width: 120px; color: rgba(156, 0, 0, .72);
  font-size: 14px; text-align: left;
}
.wbn__event {
  top: 67px; left: 15px; width: 330px; overflow: hidden;
  color: rgba(255, 255, 255, .82); font-size: 12px; text-align: center;
  text-overflow: ellipsis;
}
.wbn__reason {
  top: 83px; left: 15px; width: 330px; overflow: hidden;
  color: rgba(186, 186, 186, .82); font-size: 12px; text-align: center;
  text-overflow: ellipsis;
}
.wbn__date {
  top: 94px; right: 3px; width: 118px; color: rgba(186, 186, 186, .82);
  font-size: 10px; text-align: right;
}

@media (prefers-reduced-motion: reduce) {
  .wbn--entering, .wbn--leaving { animation-duration: 1ms; }
}
`;

  let stage = null;
  let card = null;
  let logoEl = null;
  let eventEl = null;
  let reasonEl = null;
  let dateEl = null;
  let playing = false;
  const queue = [];

  function wait(ms) {
    return new Promise((resolve) => setTimeout(() => requestAnimationFrame(resolve), ms));
  }

  function applyScale() {
    if (!stage) return;
    const widthScale = (window.innerWidth || DESIGN_WIDTH) / DESIGN_WIDTH;
    const heightScale = (window.innerHeight || DESIGN_HEIGHT) / DESIGN_HEIGHT;
    let scale = Math.min(widthScale, heightScale);
    if (!isFinite(scale) || scale <= 0) scale = 1;
    stage.style.transform = `scale(${scale})`;
  }

  function build() {
    if (stage || !document.body) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(NOTIFY_CSS);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } catch (err) {
      return;
    }

    stage = document.createElement('div');
    stage.id = 'wails-ban-notify-stage';
    stage.setAttribute('aria-live', 'polite');

    card = document.createElement('section');
    card.className = 'wbn';

    const surface = document.createElement('div');
    surface.className = 'wbn__surface';

    logoEl = document.createElement('img');
    logoEl.className = 'wbn__logo';
    logoEl.alt = '';
    const sessionLogo = document.querySelector('.wst__logo');
    if (sessionLogo && typeof sessionLogo.src === 'string') logoEl.src = sessionLogo.src;

    const title = document.createElement('p');
    title.className = 'wbn__title';
    title.textContent = 'WAILS ANTICHEAT';

    eventEl = document.createElement('p');
    eventEl.className = 'wbn__event';

    reasonEl = document.createElement('p');
    reasonEl.className = 'wbn__reason';

    dateEl = document.createElement('time');
    dateEl.className = 'wbn__date';

    card.appendChild(surface);
    card.appendChild(logoEl);
    card.appendChild(title);
    card.appendChild(eventEl);
    card.appendChild(reasonEl);
    card.appendChild(dateEl);
    stage.appendChild(card);
    document.body.appendChild(stage);

    applyScale();
    window.addEventListener('resize', applyScale);
    requestAnimationFrame(showNext);
  }

  function formatDate(unixSeconds) {
    const date = new Date(unixSeconds * 1000);
    const twoDigits = (value) => String(value).padStart(2, '0');
    return `${twoDigits(date.getDate())}.${twoDigits(date.getMonth() + 1)}.${date.getFullYear()} | ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  }

  async function showNext() {
    if (playing || !card || queue.length === 0) return;
    playing = true;
    const next = queue.shift();

    const sessionLogo = document.querySelector('.wst__logo');
    if (logoEl && sessionLogo && typeof sessionLogo.src === 'string') {
      logoEl.src = sessionLogo.src;
    }

    eventEl.textContent = `Player \u201c${next.player}\u201d was ${next.action === 'kick' ? 'kicked' : 'banned'}!`;
    reasonEl.textContent = `Reason: ${next.reason}`;
    dateEl.textContent = formatDate(next.occurredAt);

    card.className = 'wbn';
    void card.offsetWidth;
    card.className = 'wbn wbn--entering';
    await wait(ENTER_MS);
    card.className = 'wbn wbn--visible';
    await wait(DISPLAY_MS);
    card.className = 'wbn wbn--leaving';
    await wait(EXIT_MS);
    card.className = 'wbn';
    playing = false;
    showNext();
  }

  function enqueue(action, player, reason, occurredAt) {
    const cleanPlayer = player.trim();
    const cleanReason = reason.trim();
    if ((action !== 'ban' && action !== 'kick') || !cleanPlayer || !cleanReason) return;
    if (cleanPlayer.length > 256 || cleanReason.length > 256) return;
    if (!Number.isInteger(occurredAt) || occurredAt < 0 || occurredAt > 4102444800) return;
    if (/[\u0000-\u001f\u007f]/.test(cleanPlayer) || /[\u0000-\u001f\u007f]/.test(cleanReason)) return;
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push({ action, player: cleanPlayer, reason: cleanReason, occurredAt });
    showNext();
  }

  function boot() {
    build();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.type !== 'wails_ban_notify') return;
    if (typeof message.player !== 'string' || typeof message.reason !== 'string') return;
    enqueue(message.action, message.player, message.reason, message.occurredAt);
  });
})();
// === WAILS BAN/KICK NOTIFY (browser) END ===

// FiveM NUI page (the in-game CEF browser overlay, loaded via fxmanifest.lua's ui_page) —
// this is the actual video SOURCE + WebRTC answer side for multistream/live spectate.
//
// The core trick (createGameView below) is a reverse-engineered FiveM NUI quirk, not an
// official/documented feature: a WebGL context created with specific parameters, fed a
// specific sequence of texParameterf calls on a placeholder texture, ends up having that
// texture populated with FXServer's own live game framebuffer instead of the placeholder
// pixel — no compiled native component, no external resource dependency needed. Confirmed
// working in a real prior project (source reviewed directly, not guessed) — ported close to
// verbatim since this exact incantation is an empirical discovery, not something to redesign.
// Everything else here (WebRTC signaling, NUI<->Lua glue) is written fresh for this project.
//
// Talks to stuff/client/webrtc.lua via:
// - RegisterNUICallback('webrtc_event', ...) on the Lua side <- fetch('https://<resource>/webrtc_event')
// - SendNUIMessage({type, data}) on the Lua side -> window 'message' events here
(function () {
  'use strict';

  const webrtcCapabilityBytes = new Uint8Array(32);
  crypto.getRandomValues(webrtcCapabilityBytes);
  const webrtcBrowserCapability = Array.from(
    webrtcCapabilityBytes,
    (value) => value.toString(16).padStart(2, '0'),
  ).join('');
  webrtcCapabilityBytes.fill(0);
  // The NUI document often boots before an obfuscated client chunk has registered its callbacks.
  // Keep retrying until the challenge is actually confirmed instead of permanently giving up after
  // five seconds; otherwise both streaming and evidence remain unavailable for that whole session.
  let webrtcBrowserCapabilityConfirmed = false;
  let webrtcBrowserChallengePending = false;
  const WEBRTC_BROWSER_READY_RETRY_MS = 500;
  const WEBRTC_BROWSER_READY_MAX_ATTEMPTS = 240;

  // Evidence is opt-in. The secure-transport bootstrap publishes the authenticated setting before
  // this block receives any capture request; default false also covers old/stale NUI messages.
  let gameplayProofEnabled = window.__wailsGameplayProofEnabled === true;
  const EVIDENCE_ON_DEMAND_START_MAX_ATTEMPTS = 8;
  const EVIDENCE_ON_DEMAND_START_RETRY_MS = 500;
  function applyGameplayProofSetting(enabled) {
    gameplayProofEnabled = enabled === true;
    if (!gameplayProofEnabled) {
      clearQueuedEvidenceCaptures();
      stopPrerollLoop();
      stopEvidenceRecorder();
      evidenceLog('gameplay proof disabled; active evidence capture stopped');
    } else {
      startPrerollLoop();
    }
  }
  window.addEventListener('wails:gameplay-proof-config', (event) => {
    if (typeof event.detail !== 'boolean') return;
    applyGameplayProofSetting(event.detail);
  });

  // =========================================================================
  // GameView: the WebGL hook that turns this NUI page's canvas into a live mirror
  // of the actual rendered game frame.
  // =========================================================================

  const vertexShaderSrc = `
    attribute vec2 a_position;
    attribute vec2 a_texcoord;
    varying vec2 textureCoordinate;
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
      textureCoordinate = a_texcoord;
    }
  `;

  const fragmentShaderSrc = `
    varying highp vec2 textureCoordinate;
    uniform sampler2D external_texture;
    void main() {
      gl_FragColor = texture2D(external_texture, textureCoordinate);
    }
  `;

  function makeShader(gl, type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    const infoLog = gl.getShaderInfoLog(shader);
    if (infoLog) console.error(infoLog);
    return shader;
  }

  function createTexture(gl) {
    const tex = gl.createTexture();
    const texPixels = new Uint8Array([0, 0, 255, 255]);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, texPixels);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    // The magic hook sequence — this exact order is what makes FiveM's NUI compositor start
    // feeding the real game framebuffer into this texture. Do not "simplify" this sequence.
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function createBuffers(gl) {
    const vertexBuff = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuff);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const texBuff = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, texBuff);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    return { vertexBuff, texBuff };
  }

  function createProgram(gl) {
    const vertexShader = makeShader(gl, gl.VERTEX_SHADER, vertexShaderSrc);
    const fragmentShader = makeShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSrc);
    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.useProgram(program);
    const vloc = gl.getAttribLocation(program, 'a_position');
    const tloc = gl.getAttribLocation(program, 'a_texcoord');
    return { program, vloc, tloc };
  }

  function createGameView(canvas) {
    const gl = canvas.getContext('webgl', {
      antialias: false,
      depth: false,
      stencil: false,
      alpha: false,
      desynchronized: true, // key parameter for the hook to work
      failIfMajorPerformanceCaveat: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('Failed to create WebGL context');

    let isSetup = false;
    let renderInterval = null;

    function setupWebGL() {
      if (isSetup) return;
      const tex = createTexture(gl);
      const { program, vloc, tloc } = createProgram(gl);
      const { vertexBuff, texBuff } = createBuffers(gl);

      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(program, 'external_texture'), 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuff);
      gl.vertexAttribPointer(vloc, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(vloc);

      gl.bindBuffer(gl.ARRAY_BUFFER, texBuff);
      gl.vertexAttribPointer(tloc, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(tloc);

      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      isSetup = true;
    }

    function renderFrame() {
      if (!isSetup) setupWebGL();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    setupWebGL();

    return {
      renderOnce: renderFrame,
      startContinuousRender(fps) {
        this.stopContinuousRender();
        renderInterval = setInterval(renderFrame, 1000 / (fps || 24));
      },
      stopContinuousRender() {
        if (renderInterval) {
          clearInterval(renderInterval);
          renderInterval = null;
        }
      },
      destroy() {
        this.stopContinuousRender();
        isSetup = false;
      },
      isAlive() {
        return isSetup && gl && !gl.isContextLost();
      }
    };
  }

  // =========================================================================
  // Capture: lazily-started canvas + GameView + captureStream(), shared by every
  // concurrent viewer (one game, potentially many spectators).
  // =========================================================================

  // A ban request creates an on-demand, exact four-second 720p/20fps evidence source. Nothing is
  // captured merely because gameplay proof is enabled. A real multistream viewer still receives
  // the requested 1080p/30fps source until the last viewer disconnects.
  const NORMAL_CAPTURE_WIDTH = 1280;
  const NORMAL_CAPTURE_HEIGHT = 720;
  const NORMAL_CAPTURE_FPS = 40;
  const BOOSTED_CAPTURE_WIDTH = 1920;
  const BOOSTED_CAPTURE_HEIGHT = 1080;
  const BOOSTED_CAPTURE_FPS = 30;
  // Pre-roll (on for the owner's test; set false to ship without): with it on, the evidence recorder
  // runs continuously and a ban clip contains the seconds BEFORE the isolation as well. Everything it
  // adds is gated on this flag; with it off the capture only exists for a ban or a viewer, exactly
  // as before. The shared capture then idles at the recorder's own resolution and frame rate (it
  // must not be smaller than the recorder or the extra pixels are only upscaled, and it must not be
  // the old 720p/40fps render, which would cost more than the encoder it feeds).
  const EVIDENCE_PREROLL_ENABLED = true;
  // Guaranteed minimum of video before the capture request; the post-roll is what is recorded after.
  const EVIDENCE_PREROLL_MIN_MS = 3_000;
  const EVIDENCE_PREROLL_POST_MS = 1_000;
  // The capture request reaches this page a little after the server put the player into the solo
  // session (network, NUI hop), and the world only empties on this client after the same trip. The
  // screenshot is cut that much before the request arrived so it shows the scene, not the empty world.
  const EVIDENCE_ISOLATION_LEAD_MS = 400;
  // The Panel reads it from the mimeType (see evidenceScreenshotOffsetMs in ingress-api); the
  // mimeType is only length-checked on every hop (64 characters), so this adds no protocol field.
  const EVIDENCE_ISOLATION_MAX_MS = 30_000;
  // One quality preset for capture and recorder. Measured encoder cost per instance (two run at
  // once), one core of a Ryzen 7 7700: 854x480/10fps/400k 2.6%, 960x540/10/600k 3.5%,
  // 1280x720/10/800k 4.1%, 1280x720/15/1000k 6.3%. Clip size = bitsPerSecond/8 x (4..7)s and the
  // upload runs near 90KB/s, so every 100kbit/s adds roughly 0.6s before the player can be kicked.
  const PREROLL_PROFILE = { width: 1280, height: 720, fps: 10, bitsPerSecond: 800_000 };
  const IDLE_CAPTURE_WIDTH = EVIDENCE_PREROLL_ENABLED ? PREROLL_PROFILE.width : NORMAL_CAPTURE_WIDTH;
  const IDLE_CAPTURE_HEIGHT = EVIDENCE_PREROLL_ENABLED ? PREROLL_PROFILE.height : NORMAL_CAPTURE_HEIGHT;
  const IDLE_CAPTURE_FPS = EVIDENCE_PREROLL_ENABLED ? PREROLL_PROFILE.fps : NORMAL_CAPTURE_FPS;
  let captureWidth = IDLE_CAPTURE_WIDTH;
  let captureHeight = IDLE_CAPTURE_HEIGHT;
  let captureFps = IDLE_CAPTURE_FPS;
  let captureBoosted = false;
  // Quality changes rebuild the shared canvas/stream. Keep the last requested state while an
  // evidence capture owns the current recorder segment, then apply it after that clip is complete.
  let pendingCaptureBoosted = null;
  let captureCanvas = null;
  let gameView = null;
  let mediaStream = null;
  let capturingPromise = null;
  let captureGeneration = 0;

  // Health check: regularly verify that the WebGL hook still provides game content
  let healthCheckInterval = null;
  let lastHealthCheckOk = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Reusable offscreen canvas for health-check pixel sampling. `canvas` (captureCanvas) already
  // has a 'webgl' context bound (see createGameView) — per the Canvas spec, a canvas's context
  // type is fixed on first successful getContext(), so canvas.getContext('2d') here would ALWAYS
  // return null, making this health check permanently unable to ever report healthy (fixed
  // 2026-07-17: it previously always returned false via that null-guard, so startHealthCheck's
  // setInterval logged a false "capture may be broken" error every 5s forever, healthy or not).
  // drawImage() can copy a WebGL canvas's rendered pixels into a SEPARATE 2D-context canvas
  // without touching the WebGL side at all, so only this diagnostic path changes.
  let healthCheckCanvas = null;
  const HEALTH_CHECK_SAMPLE_SIZE = 20;
  // A single fixed sample point produced false positives (2026-07-23): any transient flat-colored
  // frame at that exact spot - a death/interior fade to black, the pause/interaction menu, or just
  // looking straight at a plain wall/sky - reads identically to a genuinely broken hook, and a
  // single unlucky 5s tick was enough to log it. Sampling several spread-out points and only
  // flagging when ALL of them are simultaneously flat makes that far less likely: a real frame with
  // actual game content almost never has every one of these regions uniform at once, while a truly
  // dead/placeholder canvas is uniform everywhere.
  const HEALTH_CHECK_SAMPLE_POINTS = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.5, 0.5],
    [0.25, 0.75],
    [0.75, 0.75],
  ];
  // Even with multi-point sampling, a single check can still coincide with a transient flat frame
  // across all points at once (e.g. a full-screen fade). A genuinely dead hook stays dead across
  // consecutive checks - it doesn't self-recover - so only escalate to the loud error after several
  // failures in a row instead of on the first one.
  const HEALTH_CHECK_FAIL_THRESHOLD = 3;
  const CAPTURE_FRAME_READY_TIMEOUT_MS = 3000;
  const CAPTURE_FRAME_READY_POLL_MS = 100;
  let healthCheckConsecutiveFailures = 0;

  function sampleRegionHealth(canvas, ctx, xFraction, yFraction) {
    const sampleX = Math.floor(canvas.width * xFraction);
    const sampleY = Math.floor(canvas.height * yFraction);

    ctx.drawImage(canvas, sampleX, sampleY, HEALTH_CHECK_SAMPLE_SIZE, HEALTH_CHECK_SAMPLE_SIZE, 0, 0, HEALTH_CHECK_SAMPLE_SIZE, HEALTH_CHECK_SAMPLE_SIZE);
    const data = ctx.getImageData(0, 0, HEALTH_CHECK_SAMPLE_SIZE, HEALTH_CHECK_SAMPLE_SIZE).data;

    const firstPixel = [data[0], data[1], data[2], data[3]];
    let uniform = true;
    let blueCount = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (uniform && (data[i] !== firstPixel[0] || data[i + 1] !== firstPixel[1] ||
          data[i + 2] !== firstPixel[2] || data[i + 3] !== firstPixel[3])) {
        uniform = false;
      }
      if (data[i] < 50 && data[i + 1] < 50 && data[i + 2] > 200) blueCount += 1;
    }
    return { uniform, mostlyBlue: blueCount > (data.length / 4) * 0.5 };
  }

  /** Checks whether the canvas actually contains game content (not just a black/blue image).
   * Only reports unhealthy if every sampled point looks flat/placeholder at once - see
   * HEALTH_CHECK_SAMPLE_POINTS above for why a single point isn't enough evidence on its own. */
  function checkGameViewHealth(canvas, reportWarnings = true) {
    try {
      if (!healthCheckCanvas) {
        healthCheckCanvas = document.createElement('canvas');
        healthCheckCanvas.width = HEALTH_CHECK_SAMPLE_SIZE;
        healthCheckCanvas.height = HEALTH_CHECK_SAMPLE_SIZE;
      }
      const ctx = healthCheckCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;

      const samples = HEALTH_CHECK_SAMPLE_POINTS.map(([xFraction, yFraction]) =>
        sampleRegionHealth(canvas, ctx, xFraction, yFraction));

      // If every sampled region is individually a single solid color, the canvas may be dead
      // (unless the game happens to show a completely solid-color scene at every sampled point at
      // once, which is unlikely).
      if (samples.every((sample) => sample.uniform)) {
        if (reportWarnings) {
          console.warn('[Wails] GameView health check: canvas appears static at every sampled point (all pixels same)');
        }
        return false;
      }

      // Predominantly blue (the placeholder color) at every sampled point suggests a hook failure.
      if (samples.every((sample) => sample.mostlyBlue)) {
        if (reportWarnings) {
          console.warn('[Wails] GameView health check: too much blue (placeholder color) at every sampled point');
        }
        return false;
      }

      return true;
    } catch (e) {
      if (reportWarnings) console.error('[Wails] GameView health check failed:', e);
      return false;
    }
  }

  async function waitForGameViewFrame(canvas, view, setupGeneration) {
    const deadline = Date.now() + CAPTURE_FRAME_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (captureGeneration !== setupGeneration || captureCanvas !== canvas || gameView !== view) {
        throw new Error('capture_setup_superseded');
      }
      if (view && view.isAlive() && checkGameViewHealth(canvas, false)) return true;
      await sleep(CAPTURE_FRAME_READY_POLL_MS);
    }
    // A legitimate game fade can be uniformly black too. Pixel content is only a warmup hint,
    // never a reason to reject a valid peer; the Panel still waits for an actual decoded frame.
    return false;
  }

  function startHealthCheck(canvas) {
    if (healthCheckInterval) clearInterval(healthCheckInterval);
    healthCheckConsecutiveFailures = 0;
    healthCheckInterval = setInterval(() => {
      if (!canvas || !gameView || !gameView.isAlive()) {
        // Context loss is a hard technical fact, not a pixel-sampling heuristic - worth surfacing
        // immediately rather than waiting on the consecutive-failure threshold below.
        console.warn('[Wails] GameView health check: context lost or destroyed');
        lastHealthCheckOk = false;
        return;
      }
      if (window.__wailsDevMode !== true) return;
      lastHealthCheckOk = checkGameViewHealth(canvas);
      if (!lastHealthCheckOk) {
        healthCheckConsecutiveFailures += 1;
        if (healthCheckConsecutiveFailures >= HEALTH_CHECK_FAIL_THRESHOLD) {
          // Only warn; do not restart automatically because that could interrupt the stream
          // The operator can see in the log that the hook is no longer working.
          console.error(`[Wails] GameView health check FAILED — capture may be broken! (${healthCheckConsecutiveFailures} consecutive checks)`);
        }
      } else {
        if (healthCheckConsecutiveFailures >= HEALTH_CHECK_FAIL_THRESHOLD) {
          console.log('[Wails] GameView health check recovered');
        }
        healthCheckConsecutiveFailures = 0;
      }
    }, 5000);
  }

  /** Sets up the canvas + hook and waits for it to actually start receiving real game frames
   * before handing back the MediaStream. The hook doesn't attach instantly — grabbing
   * captureStream() immediately after creating the WebGL context produced a black frame in
   * first-round real-world testing (the canvas defaults to opaque black until something is
   * actually drawn to it, and the very first render tick can land before the hook is live).
   */
  async function ensureCapturing() {
    if (mediaStream) return mediaStream;
    if (capturingPromise) return capturingPromise;

    const setupGeneration = captureGeneration;
    const canvas = document.createElement('canvas');
    canvas.width = captureWidth;
    canvas.height = captureHeight;
    const view = createGameView(canvas);
    captureCanvas = canvas;
    gameView = view;

    const operation = (async () => {
      let stream = null;
      try {
        await sleep(500);
        if (captureGeneration !== setupGeneration || captureCanvas !== canvas || gameView !== view) {
          throw new Error('capture_setup_superseded');
        }
        view.startContinuousRender(captureFps);
        await sleep(150);
        if (captureGeneration !== setupGeneration || captureCanvas !== canvas || gameView !== view) {
          throw new Error('capture_setup_superseded');
        }

        // Health-Check starten
        startHealthCheck(canvas);

        stream = canvas.captureStream(captureFps);
        if (captureGeneration !== setupGeneration || captureCanvas !== canvas || gameView !== view) {
          throw new Error('capture_setup_superseded');
        }

        // Validate real content actually made it through — a canvas that's still solid black or
        // solid placeholder-blue produces a tiny/empty encoded blob. Doesn't block the stream
        // (still returns it either way), just makes a hook failure visible instead of silent.
        canvas.toBlob(
          (blob) => {
            if (captureGeneration !== setupGeneration || captureCanvas !== canvas) return;
            if (!blob || blob.size < 1000) {
              console.error('[Wails] GameView hook may not be capturing real game content — test blob size:', blob && blob.size);
              lastHealthCheckOk = false;
            } else {
              // console.log('[Wails] GameView hook capturing OK, test blob size:', blob.size); // test print, silenced 2026-07-23
              lastHealthCheckOk = true;
            }
          },
          'image/webp',
          0.5
        );

        mediaStream = stream;
        return stream;
      } catch (err) {
        if (stream) stream.getTracks().forEach((track) => track.stop());
        view.destroy();
        if (captureCanvas === canvas) captureCanvas = null;
        if (gameView === view) gameView = null;
        if (mediaStream === stream) mediaStream = null;
        if (!err || err.message !== 'capture_setup_superseded') {
          console.error('[Wails] Failed to set up capture:', err);
        }
        throw err;
      }
    })();
    capturingPromise = operation;
    try {
      return await operation;
    } finally {
      if (capturingPromise === operation) capturingPromise = null;
    }
  }

  // =========================================================================
  // On-demand ban evidence. No recorder or evidence stream exists until the server explicitly
  // requests a capture for a ban workflow.
  // =========================================================================

  const EVIDENCE_CAPTURE_DURATION_MS = 4_000;
  // MediaRecorder/WebM timestamps can end a fraction below the wall-clock stop boundary, which
  // makes a nominal clip render one second short in browsers. One small encoder-close margin
  // guarantees at least five playable seconds without adding another full recorder slice.
  const EVIDENCE_RECORDER_CLOSE_MARGIN_MS = 100;
  const EVIDENCE_SLICE_MS = 500;
  // Evidence has its own 720p track so a spectator quality transition cannot change a ban clip in
  // progress. The bitrate remains bounded, while the four-MiB hard ceiling accommodates FiveM
  // CEF's known tendency to overshoot MediaRecorder's bitrate hint in high-motion scenes.
  // Measured 2026-08-29 across two chunk sizes: 16KiB gave 188ms/chunk, 32KiB gave 335ms/chunk,
  // and throughput barely moved (85 -> 93 KB/s). The upload is bandwidth-bound around 90KB/s, not
  // round-trip-bound, so no further chunking or ACK-window change buys anything - only fewer bytes
  // do. A 5s clip at 2Mbps is ~1.2MiB, which is ~13s of upload the player spends still connected.
  //
  // Halving the bitrate halves that directly. 720p is kept: at this bitrate the resolution is not
  // what costs, and a legible clip is the entire point of recording one. Frame rate came down
  // with it - 20fps at 750kbps leaves the encoder ~37kbit per frame, roughly double what 40fps
  // at 2Mbps gave it per frame, so each frame stays sharp while there are fewer of them to
  // encode. Motion is choppier; for a clip of an already-isolated player that is the cheap half.
  const EVIDENCE_CAPTURE_WIDTH = 1280;
  const EVIDENCE_CAPTURE_HEIGHT = 720;
  const EVIDENCE_CAPTURE_FPS = 20;
  const EVIDENCE_VIDEO_BITS_PER_SECOND = 750_000;
  // With pre-roll the recorder uses PREROLL_PROFILE: 3-6s pre-roll plus the 1s post-roll is a
  // 4-7s clip (~400-700KB at 800kbps), against ~375KB for today's 4s clip.
  const EVIDENCE_PROFILE = EVIDENCE_PREROLL_ENABLED
    ? PREROLL_PROFILE
    : {
      width: EVIDENCE_CAPTURE_WIDTH,
      height: EVIDENCE_CAPTURE_HEIGHT,
      fps: EVIDENCE_CAPTURE_FPS,
      bitsPerSecond: EVIDENCE_VIDEO_BITS_PER_SECOND,
    };
  // Must stay small even after base64 inflates it (~4/3x) plus the JSON envelope + session token
  // riding along in the same TriggerServerEvent call (see client.lua's evidence_upload relay) -
  // the previous 18KB raw (~24.5KB base64) was already over FXServer's reliable-network-event
  // ceiling before encoding overhead was even accounted for, so every capture kicked the player
  // on the very first chunk instead of uploading anything. 4KB raw -> ~5.5KB base64 left real
  // margin under that ceiling for a DIRECT unencrypted TriggerServerEvent. Reviewed 2026-07-18.
  //
  // Reviewed again 2026-07-22 after evidence uploads went silent a second time, same root cause,
  // one layer deeper: since Secure Transport v2 (see the secure-transport block at the top of
  // this file), every C2S message - including this one - gets wrapped in AES-256-GCM + its own
  // base64 + a JSON frame envelope
  // (sessionId/epoch/sequence/lane) before it ever becomes the TriggerServerEvent argument. That
  // adds ~40% on top of the already-tuned 4KB/5.5KB figure above (ciphertext+tag, then base64'd
  // again, then wrapped in {v,sid,e,q,l,i,c}), pushing the real wire frame back close to/over the
  // same ceiling the 2026-07-18 fix was tuned against - and no test here ever sends a real frame
  // over actual FXServer networking, so this regressed silently exactly like the first time.
  // Evidence uses Cfx's metered latent-event carrier instead of the normal reliable-event queue.
  //
  // The 16KiB above was tuned twice (2026-07-18, 2026-07-22) against FXServer's size ceiling for
  // RELIABLE network events. Evidence has since moved to the latent carrier, which meters bytes
  // itself and is built for multi-KiB payloads, so that ceiling no longer applies - but the chunk
  // size stayed behind and turned into the dominant cost of a ban. Measured 2026-08-29: a 1.5MiB
  // clip took 96 chunks and 18.1s of the 19.7s total, ~188ms per chunk, at ~87KB/s against a
  // 512KB/s latent budget. The line is idle almost the whole time because
  // EVIDENCE_ACK_WINDOW_CHUNKS = 1 makes every chunk wait out a full
  // NUI -> Lua -> latent -> server -> fsync -> ACK round trip.
  //
  // 48KiB cuts that to ~32 round trips without touching the ACK window: keeping exactly one latent
  // transfer in flight is what stops two of them overtaking each other and failing the capture on
  // an out-of-order chunkIndex. 48KiB base64-encodes to 65536 chars, and after the AES-GCM +
  // base64 + JSON envelope (~40%) the frame lands near 92KB - comfortably under the 192KiB
  // transport cap, with room for CEF's bitrate overshoot.
  //
  // 48KiB was too far: evidence_upload carries its own plaintext ceiling in ingress.js's
  // KIND_LIMITS, which the frame-level 192KiB cap says nothing about. 48KiB base64-encodes to
  // 65536 chars and was rejected as message_kind_too_large on the first chunk, which replaced
  // the transport session and left the ban with no evidence at all. 32KiB encodes to 43692
  // chars, fits a 64KiB kind limit with margin, and still halves the round trips against the
  // original 16KiB.
  const EVIDENCE_UPLOAD_CHUNK_BYTES = 32 * 1024;
  // Five seconds at the requested 2Mbps is roughly 1.25MiB. Four MiB leaves codec/container and
  // CEF-overshoot margin without allowing an unbounded client upload.
  const EVIDENCE_MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
  const EVIDENCE_STREAM_POLL_MS = 25;
  // Replace blind per-frame delays with a real FXServer disk-cache acknowledgement after every
  // latent transfer. At most one evidence packet is therefore active at a time.
  const EVIDENCE_ACK_WINDOW_CHUNKS = 1;
  const EVIDENCE_SERVER_ACK_TIMEOUT_MS = 10_000;
  const EVIDENCE_SEND_RECEIPT_TIMEOUT_MS = 10_000;
  const evidenceSendReceipts = new Map();
  const evidenceServerAckStates = new Map();

  window.addEventListener('wails:secure-transport-stopped', () => {
    for (const [receiptId, pending] of evidenceSendReceipts.entries()) {
      evidenceSendReceipts.delete(receiptId);
      clearTimeout(pending.timeoutId);
      pending.reject(new Error('secure_transport_stopped'));
    }
    for (const captureId of Array.from(evidenceServerAckStates.keys())) {
      clearEvidenceServerAckState(captureId);
    }
    clearQueuedEvidenceCaptures();
  });

  window.addEventListener('wails:secure-transport-send-complete', (event) => {
    const detail = event && event.detail;
    if (!detail || typeof detail.receiptId !== 'string') return;
    const pending = evidenceSendReceipts.get(detail.receiptId);
    if (!pending) return;
    evidenceSendReceipts.delete(detail.receiptId);
    clearTimeout(pending.timeoutId);
    if (detail.success === true) {
      pending.resolve();
    } else {
      pending.reject(new Error('secure_transport_send_' + String(detail.error || 'failed')));
    }
  });

  function createEvidenceSendReceipt() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const receiptId = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
    bytes.fill(0);
    let entry;
    const promise = new Promise((resolve, reject) => {
      entry = {
        resolve,
        reject,
        timeoutId: setTimeout(() => {
          evidenceSendReceipts.delete(receiptId);
          reject(new Error('secure_transport_send_timeout'));
        }, EVIDENCE_SEND_RECEIPT_TIMEOUT_MS),
      };
      evidenceSendReceipts.set(receiptId, entry);
    });
    return {
      receiptId,
      promise,
      cancel() {
        if (evidenceSendReceipts.get(receiptId) !== entry) return;
        evidenceSendReceipts.delete(receiptId);
        clearTimeout(entry.timeoutId);
        entry.reject(new Error('secure_transport_send_cancelled'));
      },
    };
  }

  function acceptEvidenceServerAck(captureId, nextChunk) {
    if (
      typeof captureId !== 'string'
      || !Number.isInteger(nextChunk)
      || nextChunk < 0
      || nextChunk > (EVIDENCE_MAX_UPLOAD_BYTES / EVIDENCE_UPLOAD_CHUNK_BYTES)
    ) {
      return;
    }
    let state = evidenceServerAckStates.get(captureId);
    if (!state) {
      // -1 means no server boundary has been acknowledged. Zero is the explicit durable-begin
      // ACK; positive values are the next accepted chunk index.
      state = { highest: -1, waiters: [] };
      evidenceServerAckStates.set(captureId, state);
    }
    if (nextChunk <= state.highest) return;
    state.highest = nextChunk;
    const pending = [];
    for (const waiter of state.waiters) {
      if (state.highest >= waiter.target) {
        clearTimeout(waiter.timeoutId);
        waiter.resolve();
      } else {
        pending.push(waiter);
      }
    }
    state.waiters = pending;
  }

  function waitForEvidenceServerAck(captureId, target) {
    let state = evidenceServerAckStates.get(captureId);
    if (!state) {
      state = { highest: -1, waiters: [] };
      evidenceServerAckStates.set(captureId, state);
    }
    if (state.highest >= target) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = {
        target,
        resolve,
        reject,
        timeoutId: setTimeout(() => {
          const current = evidenceServerAckStates.get(captureId);
          if (current) current.waiters = current.waiters.filter((entry) => entry !== waiter);
          reject(new Error('evidence_server_ack_timeout'));
        }, EVIDENCE_SERVER_ACK_TIMEOUT_MS),
      };
      state.waiters.push(waiter);
    });
  }

  function clearEvidenceServerAckState(captureId) {
    const state = evidenceServerAckStates.get(captureId);
    evidenceServerAckStates.delete(captureId);
    if (!state) return;
    for (const waiter of state.waiters) {
      clearTimeout(waiter.timeoutId);
      waiter.reject(new Error('evidence_server_ack_cancelled'));
    }
  }

  let evidenceRecorder = null;
  // MediaRecorder.stop() completes asynchronously. A failed header attempt may therefore still
  // deliver its final callback after the ban capture has installed a fresh recorder. Bind every
  // callback to one monotonically increasing generation so stale data can never append headerless
  // tail chunks to the active capture.
  let evidenceRecorderGeneration = 0;
  let evidenceCanvas = null;
  let evidenceCanvasContext = null;
  let evidenceMediaStream = null;
  let evidenceRenderTimer = null;
  let evidenceMimeType = 'video/webm';
  // performance.now() at which the current evidence recorder instance started recording.
  let evidenceRecorderStartedAt = 0;
  // Chunks belonging ONLY to the current recorder generation, in emission order. WebM chunks from
  // different MediaRecorder instances must never be spliced: only the first blob of an instance
  // carries its EBML header and later frames depend on that same encoder timeline. Every ban owns
  // one freshly validated capture generation. The generation guards below also cover a failed
  // header attempt whose asynchronous `stop` event arrives after its replacement has started.
  let evidenceSegmentChunks = [];
  // Set for the duration of an in-flight capture (assembling + uploading video/screenshot) so the
  // recorder generation cannot be replaced while the capture is actively reading from it.
  let evidenceCaptureActive = false;
  let evidenceCaptureInFlight = null;
  let evidenceCaptureId = null;
  const evidenceCaptureQueue = [];
  const MAX_QUEUED_EVIDENCE_CAPTURES = 1;
  const EVIDENCE_WEBM_HEADER_WAIT_MS = 2_000;
  const EVIDENCE_WEBM_HEADER_MAX_ATTEMPTS = 2;
  const EVIDENCE_WEBM_EBML_HEADER = Object.freeze([0x1a, 0x45, 0xdf, 0xa3]);

  function clearQueuedEvidenceCaptures() {
    evidenceCaptureQueue.length = 0;
  }

  function selectEvidenceMimeType() {
    const candidates = ['video/webm;codecs=vp8', 'video/webm'];
    return candidates.find((type) => window.MediaRecorder && MediaRecorder.isTypeSupported(type)) || '';
  }

  async function ensureEvidenceMediaStream() {
    await ensureCapturing();
    const existingTrack = evidenceMediaStream && evidenceMediaStream.getVideoTracks()[0];
    if (existingTrack && existingTrack.readyState === 'live') return evidenceMediaStream;

    if (evidenceRenderTimer) {
      clearInterval(evidenceRenderTimer);
      evidenceRenderTimer = null;
    }
    if (evidenceMediaStream) {
      evidenceMediaStream.getTracks().forEach((track) => track.stop());
      evidenceMediaStream = null;
    }

    evidenceCanvas = document.createElement('canvas');
    evidenceCanvas.width = EVIDENCE_PROFILE.width;
    evidenceCanvas.height = EVIDENCE_PROFILE.height;
    evidenceCanvasContext = evidenceCanvas.getContext('2d', {
      alpha: false,
      desynchronized: true,
    });
    if (!evidenceCanvasContext) throw new Error('evidence_canvas_unavailable');

    const drawEvidenceFrame = () => {
      if (!captureCanvas || !evidenceCanvasContext) return;
      try {
        evidenceCanvasContext.drawImage(
          captureCanvas,
          0,
          0,
          EVIDENCE_PROFILE.width,
          EVIDENCE_PROFILE.height,
        );
      } catch {}
    };
    drawEvidenceFrame();
    evidenceRenderTimer = setInterval(drawEvidenceFrame, Math.floor(1000 / EVIDENCE_PROFILE.fps));
    evidenceMediaStream = evidenceCanvas.captureStream(EVIDENCE_PROFILE.fps);
    return evidenceMediaStream;
  }

  function stopEvidenceMediaStream() {
    if (evidenceRenderTimer) {
      clearInterval(evidenceRenderTimer);
      evidenceRenderTimer = null;
    }
    if (evidenceMediaStream) {
      evidenceMediaStream.getTracks().forEach((track) => track.stop());
      evidenceMediaStream = null;
    }
    evidenceCanvasContext = null;
    if (evidenceCanvas) {
      evidenceCanvas.remove();
      evidenceCanvas = null;
    }
  }

  function createEvidenceRecorderInstance(stream) {
    if (!gameplayProofEnabled) return;
    const mimeType = selectEvidenceMimeType();
    evidenceMimeType = mimeType || 'video/webm';
    const recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: EVIDENCE_PROFILE.bitsPerSecond,
    });
    const generation = evidenceRecorderGeneration + 1;
    evidenceRecorderGeneration = generation;
    const segmentChunks = [];
    evidenceSegmentChunks = segmentChunks;
    evidenceRecorder = recorder;
    recorder.ondataavailable = (event) => {
      if (evidenceRecorder !== recorder || evidenceRecorderGeneration !== generation) return;
      if (!event.data || event.data.size === 0) return;
      segmentChunks.push(event.data);
    };
    recorder.onerror = (event) => evidenceLog(
      'evidence recorder error',
      event.error || event,
    );
    recorder.start(EVIDENCE_SLICE_MS);
    evidenceRecorderStartedAt = performance.now();
  }

  // Capture-only reset with a completion signal. The upload must not send `begin` until the new
  // recorder instance (and therefore a new valid WebM header) exists.
  function resetEvidenceSegmentForCapture() {
    if (!gameplayProofEnabled || !evidenceMediaStream) {
      return Promise.reject(new Error('evidence_recorder_unavailable'));
    }
    if (!evidenceRecorder || evidenceRecorder.state === 'inactive') {
      createEvidenceRecorderInstance(evidenceMediaStream);
      return Promise.resolve();
    }

    const finished = evidenceRecorder;
    const generation = evidenceRecorderGeneration;
    return new Promise((resolve, reject) => {
      finished.onstop = () => {
        try {
          if (evidenceRecorder !== finished || evidenceRecorderGeneration !== generation) {
            reject(new Error('evidence_recorder_replaced_during_reset'));
            return;
          }
          createEvidenceRecorderInstance(evidenceMediaStream);
          resolve();
        } catch (error) {
          reject(error);
        }
      };
      try {
        finished.stop();
      } catch (error) {
        reject(error);
      }
    });
  }

  function stopEvidenceRecorder() {
    dropPrerollBackup();
    const recorder = evidenceRecorder;
    evidenceRecorderGeneration += 1;
    evidenceRecorder = null;
    evidenceSegmentChunks = [];
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try {
        recorder.stop();
      } catch {}
    }
    stopEvidenceMediaStream();
    if (!evidenceCaptureActive) stopCapturingIfIdle();
  }

  async function currentEvidenceSegmentHasWebmHeader(recorder, generation) {
    const deadline = Date.now() + EVIDENCE_WEBM_HEADER_WAIT_MS;
    while (Date.now() < deadline) {
      if (evidenceRecorder !== recorder || evidenceRecorderGeneration !== generation) return false;
      const firstChunk = evidenceSegmentChunks[0];
      if (firstChunk) {
        const header = new Uint8Array(await firstChunk.slice(0, 4).arrayBuffer());
        if (evidenceRecorder !== recorder || evidenceRecorderGeneration !== generation) {
          header.fill(0);
          return false;
        }
        const valid = header.length === EVIDENCE_WEBM_EBML_HEADER.length
          && EVIDENCE_WEBM_EBML_HEADER.every((value, index) => header[index] === value);
        header.fill(0);
        return valid;
      }
      await sleep(EVIDENCE_STREAM_POLL_MS);
    }
    return false;
  }

  async function startEvidenceRecorder() {
    if (!gameplayProofEnabled) return;
    if (evidenceRecorder && evidenceRecorder.state !== 'inactive') return;
    if (!window.MediaRecorder) {
      evidenceLog('MediaRecorder is unavailable; evidence capture is disabled');
      return;
    }

    const stream = await ensureEvidenceMediaStream();
    if (!gameplayProofEnabled) {
      stopCapturingIfIdle();
      return;
    }
    createEvidenceRecorderInstance(stream);
    log(
      'on-demand evidence recorder started:',
      EVIDENCE_PROFILE.width + 'x' + EVIDENCE_PROFILE.height,
      EVIDENCE_PROFILE.fps + 'fps',
    );
  }

  async function startEvidenceRecorderOnDemand() {
    let lastError = null;
    for (let attempt = 1; attempt <= EVIDENCE_ON_DEMAND_START_MAX_ATTEMPTS; attempt += 1) {
      if (!gameplayProofEnabled) throw new Error('gameplay_proof_disabled');
      try {
        await startEvidenceRecorder();
        if (evidenceRecorder && evidenceRecorder.state !== 'inactive') return;
        throw new Error('evidence_recorder_unavailable');
      } catch (error) {
        lastError = error;
        stopEvidenceRecorder();
        if (attempt >= EVIDENCE_ON_DEMAND_START_MAX_ATTEMPTS) break;
        await sleep(EVIDENCE_ON_DEMAND_START_RETRY_MS);
      }
    }
    throw lastError || new Error('evidence_recorder_unavailable');
  }

  // Pre-roll: two MediaRecorder instances record the evidence track, each living twice
  // EVIDENCE_PREROLL_MIN_MS and started EVIDENCE_PREROLL_MIN_MS apart, so the older one always holds
  // between MIN and 2*MIN of video. A ban capture keeps that older instance running instead of
  // starting a fresh one: the clip is a single valid WebM (MIN..2*MIN pre-roll plus the post-roll).
  // Instances are never spliced (only the first blob of one carries its header). A WebM cannot be
  // trimmed to an exact start without re-encoding, which is why the overlap exists.
  let prerollTimer = null;
  let prerollStarting = false;
  // The younger instance with its own chunk list; it becomes the main one at the next tick.
  let prerollBackup = null;

  function discardEvidenceRecorderInstance(recorder) {
    if (!recorder) return;
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    try {
      if (recorder.state !== 'inactive') recorder.stop();
    } catch {}
  }

  function dropPrerollBackup() {
    const backup = prerollBackup;
    prerollBackup = null;
    if (!backup) return;
    discardEvidenceRecorderInstance(backup.recorder);
    backup.chunks.length = 0;
  }

  function createPrerollBackup(stream) {
    const mimeType = selectEvidenceMimeType();
    const recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: EVIDENCE_PROFILE.bitsPerSecond,
    });
    const backup = { recorder, chunks: [], startedAt: 0 };
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) backup.chunks.push(event.data);
    };
    recorder.onerror = (event) => evidenceLog('evidence recorder error', event.error || event);
    recorder.start(EVIDENCE_SLICE_MS);
    backup.startedAt = performance.now();
    return backup;
  }

  // The younger instance replaces the main one. Bumping the generation voids the retired
  // instance's guarded callbacks, and the promoted one keeps writing into its own chunk list.
  function promotePrerollBackup() {
    const next = prerollBackup;
    prerollBackup = null;
    if (!next) return;
    const retired = evidenceRecorder;
    evidenceRecorderGeneration += 1;
    evidenceRecorder = next.recorder;
    evidenceSegmentChunks = next.chunks;
    evidenceRecorderStartedAt = next.startedAt;
    discardEvidenceRecorderInstance(retired);
  }

  function prerollActive() {
    return EVIDENCE_PREROLL_ENABLED && gameplayProofEnabled && !!window.MediaRecorder;
  }

  function rebuildCaptureForPreroll() {
    return ensureCapturing().then(() => undefined, () => undefined);
  }

  async function ensurePrerollRecorder() {
    if (!prerollActive() || prerollStarting || evidenceCaptureActive || evidenceCaptureInFlight) return;
    if (evidenceRecorder && evidenceRecorder.state !== 'inactive') return;
    prerollStarting = true;
    try {
      await startEvidenceRecorder();
    } catch (error) {
      evidenceLog('pre-roll recorder start failed', error && error.message ? error.message : String(error));
      stopEvidenceRecorder();
    } finally {
      prerollStarting = false;
    }
  }

  function prerollTick() {
    if (!prerollActive() || evidenceCaptureActive || evidenceCaptureInFlight) return;
    if (!evidenceRecorder || evidenceRecorder.state === 'inactive') {
      void ensurePrerollRecorder();
      return;
    }
    try {
      if (prerollBackup) promotePrerollBackup();
      prerollBackup = createPrerollBackup(evidenceMediaStream);
    } catch (error) {
      evidenceLog('pre-roll rotation failed', error && error.message ? error.message : String(error));
      dropPrerollBackup();
      stopEvidenceRecorder();
    }
  }

  function startPrerollLoop() {
    if (!prerollActive() || prerollTimer) return;
    prerollTimer = setInterval(prerollTick, EVIDENCE_PREROLL_MIN_MS);
    void ensurePrerollRecorder();
  }

  function stopPrerollLoop() {
    if (!prerollTimer) return;
    clearInterval(prerollTimer);
    prerollTimer = null;
  }

  // After a clip the finalized recorder is inactive; keep the same stream and start the next
  // instance. A recorder that is somehow still running or a lost track falls back to a full
  // restart, which the tick performs.
  function restartPrerollAfterCapture() {
    try {
      const track = evidenceMediaStream && evidenceMediaStream.getVideoTracks()[0];
      if (!track || track.readyState !== 'live') throw new Error('evidence_stream_lost');
      if (evidenceRecorder && evidenceRecorder.state !== 'inactive') throw new Error('evidence_recorder_still_active');
      createEvidenceRecorderInstance(evidenceMediaStream);
    } catch (error) {
      evidenceLog('pre-roll restart after capture failed', error && error.message ? error.message : String(error));
      stopEvidenceRecorder();
    }
  }

  function flushEvidenceRecorder() {
    return new Promise((resolve) => {
      if (!evidenceRecorder || evidenceRecorder.state === 'inactive') return resolve();
      let settled = false;
      let timeoutId = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        evidenceRecorder.removeEventListener('dataavailable', finish);
        if (timeoutId !== null) clearTimeout(timeoutId);
        resolve();
      };
      evidenceRecorder.addEventListener('dataavailable', finish, { once: true });
      timeoutId = setTimeout(finish, 300);
      try {
        evidenceRecorder.requestData();
      } catch {
        finish();
      }
    });
  }

  // requestData() emits a playable streaming prefix, but it does not close the WebM container.
  // Browsers then show 0:00 and ffprobe reports a premature EOF even though ffmpeg can still
  // salvage a screenshot. Stop the capture-owned recorder after the post-roll and wait for its
  // final dataavailable + stop events before finalizing the upload. The finally block tears the
  // on-demand recorder down.
  function finalizeEvidenceRecorderSegment() {
    const recorder = evidenceRecorder;
    if (!recorder || recorder.state === 'inactive') return Promise.resolve();

    return new Promise((resolve, reject) => {
      let settled = false;
      let timeoutId = null;
      const cleanup = () => {
        recorder.removeEventListener('stop', finish);
        recorder.removeEventListener('error', fail);
        if (timeoutId !== null) clearTimeout(timeoutId);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const fail = (event) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject((event && event.error) || new Error('evidence_recorder_finalize_failed'));
      };

      recorder.addEventListener('stop', finish, { once: true });
      recorder.addEventListener('error', fail, { once: true });
      timeoutId = setTimeout(() => {
        if (recorder.state === 'inactive') {
          finish();
        } else {
          fail({ error: new Error('evidence_recorder_finalize_timeout') });
        }
      }, 3_000);
      try {
        recorder.stop();
      } catch (error) {
        fail({ error });
      }
    });
  }

  async function postEvidenceUpload(data, options = {}) {
    if (!gameplayProofEnabled && options.allowWhenDisabled !== true) {
      throw new Error('gameplay_proof_disabled');
    }
    const receipt = createEvidenceSendReceipt();
    try {
      const callbackResult = fetch(`https://${GetParentResourceName()}/evidence_upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({
          ...data,
          browserCapability: webrtcBrowserCapability,
          sendReceipt: receipt.receiptId,
        }),
      }).then(async (response) => {
        if (!response.ok) throw new Error('evidence_upload_' + response.status);
        const body = await response.json();
        if (!body || body.success !== true) {
          throw new Error('evidence_upload_rejected_' + (body && body.error));
        }
      });
      // Lua's callback proves that it accepted the request; the receipt proves ui.js then completed
      // WebCrypto and the `secure_transport_packet` NUI callback. Only both together advance the
      // chunk loop, providing real bounded backpressure instead of a misleading enqueue ACK.
      await Promise.all([callbackResult, receipt.promise]);
    } catch (error) {
      receipt.cancel();
      throw error;
    }
  }

  function evidenceFailureCode(error) {
    const message = error && error.message ? error.message : String(error || '');
    if (message === 'evidence_clip_size_0') return 'clip_empty';
    if (message.startsWith('evidence_clip_size_')) return 'clip_too_large';
    if (message === 'gameplay_proof_disabled') return 'gameplay_proof_disabled';
    if (message.includes('recorder') || message.includes('MediaRecorder')) {
      return 'recorder_unavailable';
    }
    if (
      message.includes('evidence_upload_')
      || message.includes('secure_transport_')
      || message.includes('send_receipt_')
    ) {
      return 'transport_failed';
    }
    return 'capture_failed';
  }

  async function reportEvidenceFailure(captureId, error) {
    const failureCode = evidenceFailureCode(error);
    await postEvidenceUpload(
      {
        captureId,
        phase: 'abort',
        failureCode,
      },
      { allowWhenDisabled: true },
    );
    evidenceLog('server notified of capture abort', captureId, failureCode);
  }

  function evidenceBytesToBase64(bytes) {
    let binary = '';
    const batchSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += batchSize) {
      binary += String.fromCharCode.apply(
        null,
        bytes.subarray(offset, Math.min(offset + batchSize, bytes.length)),
      );
    }
    return btoa(binary);
  }

  // Evidence diagnostics are deliberately routed into the authenticated player dev-log stream.
  // Never use console.* here: CEF mirrors it into the player's F8 console and leaks upload timing,
  // chunk sizes and failure detail. Keep progress bounded even for the legacy 512-chunk path.
  // Follows the server's DEV switch; see publishDevModeConfig. Defaults to off so a stale or
  // missing envelope is quiet rather than chatty.
  let evidenceDebug = window.__wailsDevMode === true;
  window.addEventListener('wails:dev-mode-config', (event) => {
    if (typeof event.detail !== 'boolean') return;
    evidenceDebug = event.detail;
  });
  const EVIDENCE_CHUNK_LOG_INTERVAL = 64;
  function evidenceLog(...args) {
    if (!evidenceDebug) return;
    const message = args.map((value) => {
      if (value && typeof value.message === 'string') return value.message;
      if (typeof value === 'string') return value;
      try {
        const serialized = JSON.stringify(value);
        if (typeof serialized === 'string') return serialized;
      } catch {}
      try {
        return String(value);
      } catch {
        return '[unprintable]';
      }
    }).join(' ').replace(/[\u0000\r\n]/g, ' ').slice(0, 480);
    if (!message) return;
    fetch(`https://${GetParentResourceName()}/evidence_dev_log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        browserCapability: webrtcBrowserCapability,
        message,
      }),
    }).catch(() => {});
  }

  function createEvidenceStreamUploader(captureId) {
    const carry = new Uint8Array(EVIDENCE_UPLOAD_CHUNK_BYTES);
    let carryLength = 0;
    let chunkIndex = 0;
    let videoBytes = 0;
    let busy = false;
    let closed = false;

    const sendChunk = async (bytes) => {
      if (!gameplayProofEnabled) throw new Error('gameplay_proof_disabled');
      const chunkBase64 = evidenceBytesToBase64(bytes);
      const chunkNumber = chunkIndex + 1;
      if (chunkNumber === 1 || chunkNumber % EVIDENCE_CHUNK_LOG_INTERVAL === 0) {
        evidenceLog('sending streaming chunk', chunkNumber, 'base64Len=' + chunkBase64.length);
      }
      try {
        await postEvidenceUpload({
          captureId,
          phase: 'chunk',
          chunkIndex,
          chunkBase64,
        });
      } catch (error) {
        evidenceLog(
          'streaming chunk failed',
          chunkNumber,
          error && error.message ? error.message : String(error),
        );
        throw error;
      }
      chunkIndex += 1;
      if (chunkIndex % EVIDENCE_ACK_WINDOW_CHUNKS === 0) {
        await waitForEvidenceServerAck(captureId, chunkIndex);
      }
    };

    return {
      async append(blob) {
        if (closed) throw new Error('evidence_uploader_closed');
        if (busy) throw new Error('evidence_uploader_busy');
        busy = true;
        let incoming;
        try {
          incoming = new Uint8Array(await blob.arrayBuffer());
          if (videoBytes + incoming.byteLength > EVIDENCE_MAX_UPLOAD_BYTES) {
            // MediaRecorder's bitrate option is only a hint in FiveM CEF. A high-motion scene can
            // therefore make the next complete 500ms recorder slice cross the 4MiB spool ceiling
            // even though the already-uploaded prefix is a valid, useful WebM from the same recorder
            // instance. Keep that valid prefix and finalize it instead of aborting the whole capture.
            // Never split `incoming`: cutting a recorder slice at an arbitrary byte can corrupt the
            // EBML stream, whereas stopping at the previous dataavailable boundary remains playable.
            evidenceLog(
              'evidence byte ceiling reached; finalizing valid prefix',
              'acceptedBytes=' + videoBytes,
              'skippedSliceBytes=' + incoming.byteLength,
            );
            return false;
          }
          videoBytes += incoming.byteLength;

          let offset = 0;
          if (carryLength > 0) {
            offset = Math.min(EVIDENCE_UPLOAD_CHUNK_BYTES - carryLength, incoming.byteLength);
            carry.set(incoming.subarray(0, offset), carryLength);
            carryLength += offset;
            if (carryLength === EVIDENCE_UPLOAD_CHUNK_BYTES) {
              await sendChunk(carry);
              carry.fill(0);
              carryLength = 0;
            }
          }
          // Complete chunks can travel straight from the recorder slice. Only its final partial
          // chunk needs copying; the single private remainder buffer survives the next append.
          for (; offset + EVIDENCE_UPLOAD_CHUNK_BYTES <= incoming.byteLength; offset += EVIDENCE_UPLOAD_CHUNK_BYTES) {
            await sendChunk(incoming.subarray(offset, offset + EVIDENCE_UPLOAD_CHUNK_BYTES));
          }
          if (offset < incoming.byteLength) {
            carry.set(incoming.subarray(offset), 0);
            carryLength = incoming.byteLength - offset;
          }
          return true;
        } catch (error) {
          closed = true;
          carry.fill(0);
          carryLength = 0;
          throw error;
        } finally {
          if (incoming) incoming.fill(0);
          busy = false;
        }
      },

      async finalize() {
        if (closed) throw new Error('evidence_uploader_closed');
        if (busy) throw new Error('evidence_uploader_busy');
        busy = true;
        closed = true;
        try {
          if (videoBytes === 0) throw new Error('evidence_clip_size_0');
          if (carryLength > 0) await sendChunk(carry.subarray(0, carryLength));
          return { totalChunks: chunkIndex, videoBytes };
        } finally {
          carry.fill(0);
          carryLength = 0;
          busy = false;
        }
      },
    };
  }

  // The mimeType the clip is uploaded under: with pre-roll it carries where the player was put into
  // the solo session, as milliseconds from the clip start (see EVIDENCE_ISOLATION_LEAD_MS). Absent
  // when the clip has no pre-roll (a reset recorder starts after the isolation) or the number is out
  // of range; the Panel then keeps the first frame.
  function evidenceUploadMimeType(requestArrivedAt, retainedStartedAt, usedRetainedSegment) {
    if (!EVIDENCE_PREROLL_ENABLED || !usedRetainedSegment) return evidenceMimeType;
    const isolationMs = Math.round(requestArrivedAt - retainedStartedAt - EVIDENCE_ISOLATION_LEAD_MS);
    if (!Number.isFinite(isolationMs) || isolationMs <= 0 || isolationMs > EVIDENCE_ISOLATION_MAX_MS) {
      return evidenceMimeType;
    }
    const withIsolation = evidenceMimeType + ';wails-iso=' + isolationMs;
    return withIsolation.length <= 64 ? withIsolation : evidenceMimeType;
  }

  async function uploadEvidence(captureId) {
    if (!gameplayProofEnabled) return;
    // The server isolated the player moments before sending this request; the clock starts here,
    // before any await.
    const requestArrivedAt = performance.now();
    await startEvidenceRecorderOnDemand();
    // The capture owns the older instance; the younger one is not needed and would only encode.
    dropPrerollBackup();
    const retainedStartedAt = evidenceRecorderStartedAt;
    // Without pre-roll the recorder is created only for this request. Reset once at the detection
    // boundary so the owned generation starts with a fresh WebM header and records exactly five
    // seconds. With pre-roll the first attempt keeps the running segment (its header and the
    // seconds already recorded); only a retry resets it.
    evidenceCaptureActive = true;
    let captureDurationPromise = null;
    try {
      let captureStartedAt = 0;
      let validFreshSegment = false;
      let usedRetainedSegment = false;
      for (let attempt = 1; attempt <= EVIDENCE_WEBM_HEADER_MAX_ATTEMPTS; attempt += 1) {
        if (!(EVIDENCE_PREROLL_ENABLED && attempt === 1)) await resetEvidenceSegmentForCapture();
        const recorder = evidenceRecorder;
        const generation = evidenceRecorderGeneration;
        captureStartedAt = performance.now();
        if (await currentEvidenceSegmentHasWebmHeader(recorder, generation)) {
          validFreshSegment = true;
          usedRetainedSegment = EVIDENCE_PREROLL_ENABLED && attempt === 1;
          break;
        }
        evidenceLog('fresh recorder produced no valid WebM header; restarting before upload', attempt);
      }
      if (!validFreshSegment) throw new Error('evidence_recorder_webm_header_unavailable');

      // Open the local FXServer spool immediately and stream recorder slices during the
      // capture. Once the final WebM container bytes are durable, the existing server pipeline
      // completes the upload/ban acknowledgement and drops the isolated player with no extra wait.
      let captureDurationComplete = false;
      captureDurationPromise = (async () => {
        // Header validation consumes the first recorder slice, but that slice is already part of
        // this same capture. Count it toward the exact capture window instead of recording a full
        // additional seconds after validation.
        const remainingDuration = Math.max(
          0,
          (EVIDENCE_PREROLL_ENABLED ? EVIDENCE_PREROLL_POST_MS : EVIDENCE_CAPTURE_DURATION_MS)
            + EVIDENCE_RECORDER_CLOSE_MARGIN_MS
            - (performance.now() - captureStartedAt),
        );
        await sleep(remainingDuration);
        await finalizeEvidenceRecorderSegment();
        captureDurationComplete = true;
      })();
      const uploadMimeType = evidenceUploadMimeType(requestArrivedAt, retainedStartedAt, usedRetainedSegment);
      await postEvidenceUpload({ captureId, phase: 'begin', mimeType: uploadMimeType });
      // begin and chunk zero are distinct latent transfers and Cfx only acknowledges local
      // enqueue. Wait until the server has actually opened/fsynced the capture before allowing
      // the first video chunk onto the wire.
      await waitForEvidenceServerAck(captureId, 0);

      const uploader = createEvidenceStreamUploader(captureId);
      let segmentChunkIndex = 0;
      let byteCeilingReached = false;
      while (!byteCeilingReached && (!captureDurationComplete || segmentChunkIndex < evidenceSegmentChunks.length)) {
        while (segmentChunkIndex < evidenceSegmentChunks.length) {
          const recorderChunk = evidenceSegmentChunks[segmentChunkIndex];
          segmentChunkIndex += 1;
          if (!await uploader.append(recorderChunk)) {
            byteCeilingReached = true;
            break;
          }
        }
        if (!byteCeilingReached && !captureDurationComplete) {
          await Promise.race([captureDurationPromise, sleep(EVIDENCE_STREAM_POLL_MS)]);
        }
      }
      await captureDurationPromise;
      const completed = await uploader.finalize();
      await postEvidenceUpload({
        captureId,
        phase: 'finalize',
        totalChunks: completed.totalChunks,
        mimeType: uploadMimeType,
      });
      evidenceLog(
        'server cache completed',
        captureId,
        'videoBytes=' + completed.videoBytes,
        'videoChunks=' + completed.totalChunks,
      );
    } catch (error) {
      // Do not rotate the recorder while the capture task can still finalize it. Waiting here
      // preserves segment ownership; the server-side safety timeout still bounds a failed capture.
      if (captureDurationPromise) {
        try {
          await captureDurationPromise;
        } catch {}
      }
      throw error;
    } finally {
      const deferredCaptureBoosted = pendingCaptureBoosted;
      pendingCaptureBoosted = null;
      evidenceCaptureActive = false;
      if (deferredCaptureBoosted !== null) {
        try {
          await setCaptureQuality(deferredCaptureBoosted);
        } catch (error) {
          evidenceLog('failed to apply deferred capture quality', error);
        }
      }
      // Evidence must consume no capture resources between bans. This stops only the dedicated
      // evidence recorder/track; an independently active multistream connection remains alive.
      // With pre-roll the recorder keeps running for the next ban instead.
      if (prerollActive()) restartPrerollAfterCapture();
      else stopEvidenceRecorder();
    }
  }

  function pumpEvidenceCaptureQueue() {
    if (evidenceCaptureInFlight || !gameplayProofEnabled) return evidenceCaptureInFlight;
    const captureId = evidenceCaptureQueue.shift();
    if (!captureId) return null;

    evidenceCaptureId = captureId;
    const operation = uploadEvidence(captureId)
      .then(() => log('evidence capture transfer finished:', captureId))
      .catch(async (err) => {
        evidenceLog('upload failed', captureId, err && err.message ? err.message : String(err));
        try {
          await reportEvidenceFailure(captureId, err);
        } catch (abortError) {
          evidenceLog(
            'failed to notify server of capture abort',
            captureId,
            abortError && abortError.message ? abortError.message : String(abortError),
          );
        }
      });
    evidenceCaptureInFlight = operation.finally(() => {
      clearEvidenceServerAckState(captureId);
      evidenceCaptureInFlight = null;
      evidenceCaptureId = null;
      setTimeout(() => pumpEvidenceCaptureQueue(), 0);
    });
    return evidenceCaptureInFlight;
  }

  function captureEvidence(captureId) {
    if (!gameplayProofEnabled) {
      evidenceLog('capture skipped; gameplay proof disabled');
      return Promise.resolve(false);
    }
    if (typeof captureId !== 'string' || !/^\d+-\d+-\d+$/.test(captureId)) {
      evidenceLog('capture skipped; invalid capture id');
      return Promise.resolve(false);
    }
    if (captureId === evidenceCaptureId) return evidenceCaptureInFlight || Promise.resolve(true);
    if (evidenceCaptureQueue.includes(captureId)) return Promise.resolve(true);
    if (evidenceCaptureQueue.length >= MAX_QUEUED_EVIDENCE_CAPTURES) {
      evidenceLog('capture queue full; request rejected', captureId);
      return Promise.resolve(false);
    }
    if (evidenceCaptureInFlight) {
      evidenceLog('capture queued behind active retry boundary', captureId);
    }
    evidenceCaptureQueue.push(captureId);
    return pumpEvidenceCaptureQueue() || Promise.resolve(true);
  }

  if (gameplayProofEnabled) startPrerollLoop();

  /** Tears down the canvas/hook/stream so a later ensureCapturing() call rebuilds them from
   * scratch - used both when going fully idle and when switching capture quality, since the
   * actual pixel dimensions (not just the captureStream framerate) are baked into the canvas and
   * the WebGL hook at creation time; there's no way to resize either in place. */
  function teardownCapture() {
    captureGeneration += 1;
    // A stale setup keeps only local references and self-aborts on its next bounded checkpoint.
    // Clearing this slot lets the newest serialized quality request begin immediately.
    capturingPromise = null;
    if (healthCheckInterval) {
      clearInterval(healthCheckInterval);
      healthCheckInterval = null;
    }

    if (gameView) {
      gameView.destroy();
      gameView = null;
    }

    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      mediaStream = null;
    }

    if (captureCanvas) {
      captureCanvas.remove();
      captureCanvas = null;
    }

    lastHealthCheckOk = false;
  }

  async function applyCaptureQualityNow(boosted) {
    const requestedBoosted = boosted === true;
    if (captureBoosted === requestedBoosted) {
      return { stream: await ensureCapturing(), changed: false };
    }

    captureBoosted = requestedBoosted;
    captureWidth = requestedBoosted ? BOOSTED_CAPTURE_WIDTH : IDLE_CAPTURE_WIDTH;
    captureHeight = requestedBoosted ? BOOSTED_CAPTURE_HEIGHT : IDLE_CAPTURE_HEIGHT;
    captureFps = requestedBoosted ? BOOSTED_CAPTURE_FPS : IDLE_CAPTURE_FPS;
    log('capture quality ->', requestedBoosted ? '1080p30fps (boosted, viewer watching)' : '720p40fps (no-viewer evidence baseline)');
    teardownCapture();
    const stream = await ensureCapturing();
    return { stream, changed: true };
  }

  /** Switches between the always-on baseline quality and the boosted quality used while at least
   * one multistream viewer is watching. Rebuilding the stream during an evidence upload would stop
   * that recorder's track and truncate its post-roll. Such requests therefore collapse into one
   * last desired state, which uploadEvidence's finally block applies after releasing the segment.
   */
  let captureQualityTransition = Promise.resolve();

  function setCaptureQuality(boosted) {
    const requestedBoosted = boosted === true;
    if (evidenceCaptureActive) {
      pendingCaptureBoosted = requestedBoosted;
      return ensureCapturing();
    }

    // start_stream, offer and stop_stream are separate NUI messages and can arrive in the same
    // frame. Serialize their quality rebuilds so one request can never null/destroy another
    // request's GameView while ensureCapturing() is inside its hook-attachment wait.
    const transition = captureQualityTransition
      .catch(() => {})
      .then(async () => {
        if (evidenceCaptureActive) {
          pendingCaptureBoosted = requestedBoosted;
          return ensureCapturing();
        }
        const result = await applyCaptureQualityNow(requestedBoosted);
        return result.stream;
      });
    captureQualityTransition = transition.then(() => undefined, () => undefined);
    return transition;
  }

  function stopCapturingIfIdle() {
    if (requestedStreams.size > 0 || activeConnections.size > 0 || capturingPromise
      || (evidenceRecorder && evidenceRecorder.state !== 'inactive')) return;
    teardownCapture();
  }

  /** Last-viewer cleanup runs behind any capture transition already in progress and re-checks the
   * live stream sets when it actually executes. A stop followed immediately by a new start used
   * to queue a 1080p -> 720p rebuild that tore the GameView source down during the replacement
   * negotiation. Idle Multistream capture needs no 720p replacement, so release it directly. */
  function releaseMultistreamCaptureWhenIdle(requestedStreams, activeConnections) {
    const release = captureQualityTransition
      .catch(() => {})
      .then(() => {
        if (requestedStreams.size > 0 || activeConnections.size > 0) return;
        if (evidenceCaptureActive) {
          pendingCaptureBoosted = false;
          return;
        }
        captureBoosted = false;
        captureWidth = IDLE_CAPTURE_WIDTH;
        captureHeight = IDLE_CAPTURE_HEIGHT;
        captureFps = IDLE_CAPTURE_FPS;
        teardownCapture();
        // The running pre-roll recorder reads this capture; without a rebuild it records a frozen frame.
        if (prerollActive()) return rebuildCaptureForPreroll();
      });
    captureQualityTransition = release.then(() => undefined, () => undefined);
    return release;
  }

  // =========================================================================
  // WebRTC: one RTCPeerConnection per streamId (one per active spectator). Connection config
  // and the bitrate/framerate encoding caps are carried over from the prior project's proven
  // settings (wails-pkg/ui/src/ScreenRecorder.ts) rather than re-derived.
  // =========================================================================

  const activeConnections = new Map(); // streamId -> RTCPeerConnection
  const requestedStreams = new Set(); // stream ids that are starting or actively watched
  const streamIceServers = new Map(); // streamId -> RTCIceServer[]
  const pendingRemoteIceCandidates = new Map(); // streamId -> RTCIceCandidateInit[]
  const connectionDisconnectTimers = new Map(); // streamId -> timeout
  const MAX_PENDING_ICE_CANDIDATES = 64;
  const WEBRTC_DISCONNECT_GRACE_MS = 8000;
  // Only heartbeat-recovery streams carry a probe id. Keeping it alongside the connection means
  // normal staff multistreams never emit liveness evidence by accident.
  const heartbeatProbeStreams = new Map(); // streamId -> { probeId, healthChecks }
  // A stream that never reaches "connected" (viewer gone, stop lost, relay unreachable) otherwise
  // keeps the 1080p capture, its server-side slot and its TURN allocations until the game
  // restarts: the connection stays new/connecting, which none of the state handlers below ends.
  // The Panel's own attempt gives up after 12 s, so this is only the backstop for a lost stop.
  const STREAM_CONNECT_DEADLINE_MS = 40000;
  const streamConnectDeadlines = new Map(); // streamId -> timeout
  // Toggling a card off and straight back on is the normal Multistream workflow. Releasing the
  // shared capture the instant the last viewer leaves made every such restart pay a full canvas +
  // WebGL hook + captureStream rebuild - and the hook needs its own warmup before it delivers real
  // frames again, so the second connect was always slower than the first. Past the Panel's connect
  // deadline it retried, and each retry stopped the stream and paid the rebuild once more, which is
  // how "slower" turned into "never connects". The release is already cancellation-aware; it was
  // just never given any time to be cancelled. Hold the warm capture for a grace period instead -
  // releaseMultistreamCaptureWhenIdle still re-checks the live stream sets when it finally runs, so
  // a client nobody is watching always ends up releasing it.
  const MULTISTREAM_IDLE_RELEASE_DELAY_MS = 30000;
  let multistreamIdleReleaseTimer = null;

  function cancelMultistreamIdleRelease() {
    if (multistreamIdleReleaseTimer === null) return;
    clearTimeout(multistreamIdleReleaseTimer);
    multistreamIdleReleaseTimer = null;
  }

  function scheduleMultistreamIdleRelease() {
    cancelMultistreamIdleRelease();
    multistreamIdleReleaseTimer = setTimeout(() => {
      multistreamIdleReleaseTimer = null;
      releaseMultistreamCaptureWhenIdle(requestedStreams, activeConnections)
        .catch((err) => console.error('[Wails] Failed to release idle multistream capture:', err));
    }, MULTISTREAM_IDLE_RELEASE_DELAY_MS);
  }

  function clearStreamConnectDeadline(streamId) {
    const timer = streamConnectDeadlines.get(streamId);
    if (timer !== undefined) clearTimeout(timer);
    streamConnectDeadlines.delete(streamId);
  }

  function armStreamConnectDeadline(streamId) {
    clearStreamConnectDeadline(streamId);
    streamConnectDeadlines.set(streamId, setTimeout(() => {
      streamConnectDeadlines.delete(streamId);
      if (!requestedStreams.has(streamId)) return;
      const pc = activeConnections.get(streamId);
      if (pc && pc.connectionState === 'connected') return;
      stopStream(streamId, 'connect_timeout');
    }, STREAM_CONNECT_DEADLINE_MS));
  }

  function log(...args) {
    // WebRTC signaling test/debug prints, silenced 2026-07-23 - every call site below routes
    // through this one function, so commenting out just this line silences all of them at once.
    // console.log('[Wails]', ...args);
  }

  function sendToClientScript(eventType, data) {
    fetch(`https://${GetParentResourceName()}/webrtc_event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ eventType, data, browserCapability: webrtcBrowserCapability }),
    })
      .then((res) => log('<- client script ack for', eventType, ':', res.status))
      .catch((err) => console.error('[Wails] Failed to send webrtc_event to client script:', err));
  }

  function createPeerConnection(streamId, iceServers) {
    const stunServers = [
      {
        urls: [
          'stun:stun1.l.google.com:19302',
          'stun:stun2.l.google.com:19302',
          'stun:stun.cloudflare.com:3478',
          'stun:openrelay.metered.ca:80',
        ],
      },
    ];

    const finalIceServers = iceServers && iceServers.length ? [...stunServers, ...iceServers] : stunServers;
    // Pool size 0: every pooled session opens its own TURN allocation as soon as the connection is
    // constructed (10 for this connection, measured), and the relay has a limited port range.
    const pc = new RTCPeerConnection({
      iceServers: finalIceServers,
      iceTransportPolicy: 'all',
      iceCandidatePoolSize: 0,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        log('local ICE candidate for', streamId, ':', event.candidate.candidate);
        sendToClientScript('ice_candidate', {
          candidate: event.candidate.toJSON(),
          streamId,
        });
      } else {
        log('ICE gathering complete for', streamId);
      }
    };

    pc.oniceconnectionstatechange = () => log('ICE connection state for', streamId, '->', pc.iceConnectionState);
    pc.onsignalingstatechange = () => log('signaling state for', streamId, '->', pc.signalingState);
    pc.onconnectionstatechange = () => {
      log('connection state for', streamId, '->', pc.connectionState);
      if (pc.connectionState === 'connected') {
        const timer = connectionDisconnectTimers.get(streamId);
        if (timer) clearTimeout(timer);
        connectionDisconnectTimers.delete(streamId);
        clearStreamConnectDeadline(streamId);
        reportHeartbeatProbeHealth(streamId);
      }
      if (pc.connectionState === 'disconnected') {
        // A temporary ICE route switch is recoverable. Closing immediately here made one brief
        // network wobble tear down only some cards when several streams negotiated together.
        if (!connectionDisconnectTimers.has(streamId)) {
          const timer = setTimeout(() => {
            connectionDisconnectTimers.delete(streamId);
            if (activeConnections.get(streamId) === pc && pc.connectionState === 'disconnected') {
              stopStream(streamId, 'connection_disconnected');
            }
          }, WEBRTC_DISCONNECT_GRACE_MS);
          connectionDisconnectTimers.set(streamId, timer);
        }
        return;
      }
      if (['failed', 'closed'].includes(pc.connectionState)) {
        stopStream(streamId, `connection_${pc.connectionState}`);
      }
    };

    return pc;
  }

  /** Carries over ScreenRecorder.ts's bandwidth caps on the outgoing sender — not the cause of
   * the "no video" issue (that's negotiation, not bitrate), kept for parity with the proven
   * config since there's no reason to diverge.
   */
  function addVideoTrack(pc, stream) {
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length === 0) {
      log('No video tracks available on capture stream');
      return false;
    }

    const track = videoTracks[0].clone();
    log('Adding video track:', track.id, 'readyState:', track.readyState, 'enabled:', track.enabled);

    const sender = pc.addTrack(track, stream);
    const params = sender.getParameters();
    // FiveM's CEF can expose a sender without a negotiated encoding layer. Creating one by hand
    // makes setParameters reject with an InvalidModificationError/DOMException. Keep WaveShield's
    // proven contract: tune an existing layer only; a sender without one keeps WebRTC's defaults.
    const encoding = Array.isArray(params.encodings) ? params.encodings[0] : null;
    if (encoding) {
      encoding.maxBitrate = 600000;
      encoding.maxFramerate = captureFps;
      encoding.scaleResolutionDownBy = 1.0;
      try {
        Promise.resolve(sender.setParameters(params)).catch(() => {});
      } catch {}
    }

    return true;
  }

  function reportHeartbeatProbeHealth(streamId) {
    const probe = heartbeatProbeStreams.get(streamId);
    const pc = activeConnections.get(streamId);
    if (!probe || !pc || pc.connectionState !== 'connected') return;
    if (probe.healthChecks >= 2) return;

    probe.healthChecks += 1;
    sendToClientScript('heartbeat_probe_health', {
      streamId,
      probeId: probe.probeId,
      sequence: probe.healthChecks,
    });

    // A second connected observation after a short interval rules out one duplicated state
    // callback being misread as continued liveness. The server enforces the same minimum gap.
    if (probe.healthChecks === 1) {
      setTimeout(() => reportHeartbeatProbeHealth(streamId), 2000);
    }
  }

  async function handleStartStream(streamId, iceServers, probeId) {
    requestedStreams.add(streamId);
    cancelMultistreamIdleRelease();
    armStreamConnectDeadline(streamId);
    if (iceServers && iceServers.length) streamIceServers.set(streamId, iceServers);
    if (!pendingRemoteIceCandidates.has(streamId)) pendingRemoteIceCandidates.set(streamId, []);
    if (typeof probeId === 'string' && probeId.length > 0 && probeId.length <= 128) {
      heartbeatProbeStreams.set(streamId, { probeId, healthChecks: 0 });
    } else {
      heartbeatProbeStreams.delete(streamId);
    }
    log('start_stream for', streamId, '- warming up capture');

    try {
      await setCaptureQuality(true);
      if (!requestedStreams.has(streamId)) return;
    } catch (err) {
      if (!requestedStreams.has(streamId)) return;
      console.error('[Wails] Failed to warm up capture for start_stream:', err);
      sendToClientScript('stream_error', {
        streamId,
        error: 'capture_setup_failed: ' + err.message,
      });
      stopStream(streamId, 'capture_setup_failed');
      return;
    }

    sendToClientScript('stream_started', { streamId });
  }

  async function handleOffer(offer, streamId) {
    log('webrtc_offer received for', streamId, 'sdp type:', offer && offer.type);

    try {
      if (!requestedStreams.has(streamId)) return;
      const stream = await setCaptureQuality(true);
      if (!requestedStreams.has(streamId)) return;
      // A live canvas track can still contain only its initial black frame. Visible Multistreams
      // wait for actual GameView pixels before negotiating it. Hidden heartbeat probes intentionally
      // keep their transport-only contract and must not depend on the current scene's pixel colors.
      if (!heartbeatProbeStreams.has(streamId)) {
        await waitForGameViewFrame(captureCanvas, gameView, captureGeneration);
        if (!requestedStreams.has(streamId)) return;
      }
      log('capture ready, video tracks on stream:', stream.getVideoTracks().length);

      if (activeConnections.has(streamId)) {
        throw new Error('Duplicate offer for active stream');
      }

      const pc = createPeerConnection(streamId, streamIceServers.get(streamId));
      if (!addVideoTrack(pc, stream)) {
        throw new Error('No video track available from capture');
      }

      activeConnections.set(streamId, pc);

      await pc.setRemoteDescription(offer);
      if (!requestedStreams.has(streamId) || activeConnections.get(streamId) !== pc) return;
      log('remote description (offer) set for', streamId);

      // Browser ICE requests are independent HTTP calls and can overtake the offer. Apply every
      // candidate that arrived early now that the remote description exists instead of dropping
      // the candidate and leaving this one stream unable to connect.
      const queuedCandidates = pendingRemoteIceCandidates.get(streamId) || [];
      pendingRemoteIceCandidates.delete(streamId);
      for (const candidate of queuedCandidates) {
        try {
          await pc.addIceCandidate(candidate);
        } catch (err) {
          console.warn('[Wails] Failed to add queued ICE candidate:', err);
        }
      }

      const answer = await pc.createAnswer({
        offerToReceiveVideo: false,
        offerToReceiveAudio: false,
      });
      if (!requestedStreams.has(streamId) || activeConnections.get(streamId) !== pc) return;
      await pc.setLocalDescription(answer);
      if (!requestedStreams.has(streamId) || activeConnections.get(streamId) !== pc) return;
      log('local description (answer) set for', streamId);

      sendToClientScript('answer', {
        answer: { type: answer.type, sdp: answer.sdp },
        streamId,
      });
    } catch (err) {
      if (!requestedStreams.has(streamId)) return;
      console.error('[Wails] Failed to handle WebRTC offer:', err);
      sendToClientScript('stream_error', {
        streamId,
        error: 'offer_failed: ' + err.message,
      });
      stopStream(streamId, 'offer_failed');
    }
  }

  async function handleIceCandidate(candidate, streamId) {
    if (!requestedStreams.has(streamId)) return;
    const pc = activeConnections.get(streamId);
    if (!pc || !pc.remoteDescription) {
      const queued = pendingRemoteIceCandidates.get(streamId) || [];
      if (queued.length >= MAX_PENDING_ICE_CANDIDATES) queued.shift();
      queued.push(candidate);
      pendingRemoteIceCandidates.set(streamId, queued);
      log('Queued early ICE candidate for', streamId);
      return;
    }

    try {
      await pc.addIceCandidate(candidate);
      log('remote ICE candidate added for', streamId);
    } catch (err) {
      console.warn('[Wails] Failed to add ICE candidate:', err);
    }
  }

  function stopStream(streamId, reason) {
    log('stopping stream', streamId, 'reason:', reason);

    requestedStreams.delete(streamId);
    clearStreamConnectDeadline(streamId);
    const disconnectTimer = connectionDisconnectTimers.get(streamId);
    if (disconnectTimer) clearTimeout(disconnectTimer);
    connectionDisconnectTimers.delete(streamId);
    pendingRemoteIceCandidates.delete(streamId);

    const pc = activeConnections.get(streamId);
    if (pc) {
      // Remove before close(): some CEF builds synchronously emit the `closed` state and would
      // otherwise recurse into stopStream for the same connection.
      activeConnections.delete(streamId);
      pc.getSenders().forEach((sender) => sender.track && sender.track.stop());
      pc.close();
    }

    streamIceServers.delete(streamId);
    heartbeatProbeStreams.delete(streamId);
    sendToClientScript('stream_stopped', {
      streamId,
      reason: reason || 'stopped',
    });

    // Last viewer gone: arm the grace period instead of releasing now. A replacement start inside
    // the window cancels it and reuses the warm 1080p capture; otherwise the queued release runs
    // and still re-checks both stream sets before tearing anything down.
    if (requestedStreams.size === 0 && activeConnections.size === 0) {
      scheduleMultistreamIdleRelease();
      return;
    }
    stopCapturingIfIdle();
  }

  // Player screenshots (Panel Players page, AGENTS.md "Spieler-Screenshots"): reuses the shared
  // capture, touches no viewer/quality/evidence path, releases only through stopCapturingIfIdle().
  const SCREENSHOT_WIDTH = 480;
  const SCREENSHOT_HEIGHT = 270;
  // Same limit as SCREENSHOT_MAX_JPEG_BYTES in packages/types and KIND_LIMITS.screenshot in ingress.js.
  const SCREENSHOT_MAX_JPEG_BYTES = 40 * 1024;
  const SCREENSHOT_JPEG_QUALITIES = [0.6, 0.48, 0.36, 0.26];
  const SCREENSHOT_CAPTURE_RELEASE_MS = 30_000;
  const SCREENSHOT_REQUEST_TIMEOUT_MS = 10_000;
  let screenshotBusy = false;
  let screenshotCanvas = null;
  let screenshotReleaseTimer = null;

  function armScreenshotCaptureRelease() {
    if (screenshotReleaseTimer) clearTimeout(screenshotReleaseTimer);
    screenshotReleaseTimer = setTimeout(() => {
      screenshotReleaseTimer = null;
      if (!screenshotBusy) stopCapturingIfIdle();
    }, SCREENSHOT_CAPTURE_RELEASE_MS);
  }

  function screenshotBlobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result);
        const comma = text.indexOf(',');
        if (comma < 0) reject(new Error('screenshot_read_failed'));
        else resolve(text.slice(comma + 1));
      };
      reader.onerror = () => reject(reader.error || new Error('screenshot_read_failed'));
      reader.readAsDataURL(blob);
    });
  }

  // null for a flat frame (fade, loading screen, dead hook): nothing to show, not an error.
  async function captureScreenshotBlob() {
    await ensureCapturing();
    const source = captureCanvas;
    if (!source || !gameView || !gameView.isAlive()) throw new Error('capture_unavailable');
    if (!checkGameViewHealth(source, false)) return null;
    if (!screenshotCanvas) {
      screenshotCanvas = document.createElement('canvas');
      screenshotCanvas.width = SCREENSHOT_WIDTH;
      screenshotCanvas.height = SCREENSHOT_HEIGHT;
    }
    const context = screenshotCanvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('screenshot_canvas_unavailable');
    context.drawImage(source, 0, 0, source.width, source.height, 0, 0, SCREENSHOT_WIDTH, SCREENSHOT_HEIGHT);
    for (const quality of SCREENSHOT_JPEG_QUALITIES) {
      const blob = await new Promise((resolve) => screenshotCanvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) throw new Error('screenshot_encode_failed');
      if (blob.size <= SCREENSHOT_MAX_JPEG_BYTES) return blob;
    }
    throw new Error('screenshot_too_large');
  }

  async function handleScreenshotRequest(nonce) {
    if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) return;
    if (screenshotBusy) return;
    screenshotBusy = true;
    let result;
    try {
      const blob = await Promise.race([
        captureScreenshotBlob(),
        sleep(SCREENSHOT_REQUEST_TIMEOUT_MS).then(() => {
          throw new Error('screenshot_timeout');
        }),
      ]);
      result = blob ? { ok: true, jpeg: await screenshotBlobToBase64(blob) } : { ok: false, reason: 'blank' };
    } catch (error) {
      result = { ok: false, reason: 'error' };
    } finally {
      screenshotBusy = false;
    }
    armScreenshotCaptureRelease();
    fetch(`https://${GetParentResourceName()}/screenshot_result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ browserCapability: webrtcBrowserCapability, nonce, ...result }),
    }).catch(() => {});
  }

  // =========================================================================
  // NUI message dispatch (Lua -> here, via SendNUIMessage in stuff/client/webrtc.lua)
  // =========================================================================

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || !message.type || message.browserCapability !== webrtcBrowserCapability) return;

    const data = message.data || {};

    if (message.type === 'webrtc_capability_challenge') {
      if (typeof data.challenge !== 'string') return;
      webrtcBrowserChallengePending = true;
      fetch(`https://${GetParentResourceName()}/webrtc_browser_confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({
          browserCapability: webrtcBrowserCapability,
          challenge: data.challenge,
        }),
      })
        .then((response) => {
          if (!response.ok) throw new Error(`webrtc_browser_confirm_${response.status}`);
          return response.json();
        })
        .then((body) => {
          if (!body || body.success !== true) throw new Error('webrtc_browser_confirm_rejected');
          webrtcBrowserCapabilityConfirmed = true;
          webrtcBrowserChallengePending = false;
          return undefined;
        })
        .catch(() => {
          webrtcBrowserCapabilityConfirmed = false;
          webrtcBrowserChallengePending = false;
          setTimeout(() => announceWebrtcBrowserReady(0), WEBRTC_BROWSER_READY_RETRY_MS);
        });
      return;
    }

    switch (message.type) {
      case 'start_stream':
        handleStartStream(data.streamId, data.iceServers, data.probeId);
        break;
      case 'webrtc_offer':
        handleOffer(data.offer, data.streamId);
        break;
      case 'webrtc_ice_candidate':
        handleIceCandidate(data.candidate, data.streamId);
        break;
      case 'stop_stream':
        stopStream(data.streamId, 'requested');
        break;
      case 'capture_evidence':
        captureEvidence(data.captureId);
        break;
      case 'capture_screenshot':
        handleScreenshotRequest(data.nonce);
        break;
      case 'evidence_upload_ack':
        acceptEvidenceServerAck(data.captureId, data.nextChunk);
        break;
      case 'gameplay_proof_config':
        if (typeof data.enabled === 'boolean') {
          applyGameplayProofSetting(data.enabled);
        }
        break;
      case 'internal_cheat_probe':
        internalCheatArmed = data.armed === true;
        if (!internalCheatArmed) cancelInternalCheatMove();
        break;
      default:
        break;
    }
  });

  // =========================================================================
  // Internal-cheat input probe (AntiInternalCheatV1/V3/V4). Lua arms it only while it holds the NUI
  // focus for a probe window; outside that the page posts nothing. The page only reports raw
  // events - counters and judgement live in Lua, and a callback without the confirmed page
  // capability is rejected there.
  // =========================================================================
  let internalCheatArmed = false;
  let internalCheatLastMoveAt = 0;
  let internalCheatMoveTimer = null;
  const INTERNAL_CHEAT_MOVE_THROTTLE_MS = 100;

  function cancelInternalCheatMove() {
    if (internalCheatMoveTimer === null) return;
    clearTimeout(internalCheatMoveTimer);
    internalCheatMoveTimer = null;
  }

  // A throttled move is sent once the window ends, never dropped: the V4 probe's cursor jump must reach Lua even
  // when the player's own mouse move came less than 100 ms before it.
  function flushInternalCheatMove() {
    cancelInternalCheatMove();
    if (!internalCheatArmed) return;
    internalCheatLastMoveAt = performance.now();
    postInternalCheat('internal_cheat_mousemove');
  }

  function postInternalCheat(name) {
    if (!webrtcBrowserCapabilityConfirmed) return;
    fetch(`https://${GetParentResourceName()}/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ browserCapability: webrtcBrowserCapability }),
    }).catch(() => {});
  }

  window.addEventListener(
    'mousedown',
    (event) => {
      if (internalCheatArmed && event.button === 0) postInternalCheat('internal_cheat_mousedown');
    },
    true,
  );
  window.addEventListener(
    'mousemove',
    () => {
      if (!internalCheatArmed) return;
      const wait = INTERNAL_CHEAT_MOVE_THROTTLE_MS - (performance.now() - internalCheatLastMoveAt);
      if (wait > 0) {
        if (internalCheatMoveTimer === null) internalCheatMoveTimer = setTimeout(flushInternalCheatMove, wait);
        return;
      }
      flushInternalCheatMove();
    },
    true,
  );

  // Establish a per-page capability before Lua accepts WebRTC/evidence callbacks. Retry because
  // the NUI document can execute well before an obfuscated client chunk has registered its
  // callbacks. A ready HTTP response is not enough: only the subsequent challenge confirmation
  // proves that Lua has accepted this exact page capability.
  function announceWebrtcBrowserReady(attempt) {
    if (webrtcBrowserCapabilityConfirmed || webrtcBrowserChallengePending) return;
    fetch(`https://${GetParentResourceName()}/webrtc_browser_ready`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ browserCapability: webrtcBrowserCapability }),
    })
      .then((response) => {
        if (!response.ok) throw new Error(`webrtc_browser_ready_${response.status}`);
        return response.json();
      })
      .then((body) => {
        if (!body || body.success !== true) throw new Error('webrtc_browser_ready_rejected');
        if (attempt < WEBRTC_BROWSER_READY_MAX_ATTEMPTS) {
          setTimeout(() => announceWebrtcBrowserReady(attempt + 1), WEBRTC_BROWSER_READY_RETRY_MS);
        }
      })
      .catch(() => {
        if (attempt < WEBRTC_BROWSER_READY_MAX_ATTEMPTS) {
          setTimeout(() => announceWebrtcBrowserReady(attempt + 1), WEBRTC_BROWSER_READY_RETRY_MS);
        }
      });
  }
  announceWebrtcBrowserReady(0);

  // Legacy NUI DevTools detector. FiveM mirrors every NUI console call into F8, so ask Lua whether
  // both existing rollout gates are armed before emitting the inspection object. This keeps the
  // default-disabled detector completely silent while preserving it when explicitly enabled.
  let legacyDevtoolsSignalInFlight = false;
  function signalLegacyDevtoolsInspection() {
    if (legacyDevtoolsSignalInFlight || !webrtcBrowserCapabilityConfirmed) return;
    legacyDevtoolsSignalInFlight = true;
    fetch(`https://${GetParentResourceName()}/legacy_devtools`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ browserCapability: webrtcBrowserCapability }),
    })
      .catch(() => {})
      .finally(() => {
        setTimeout(() => {
          legacyDevtoolsSignalInFlight = false;
        }, 10000);
      });
  }

  const legacyDevtoolsProbe = Object.create(new Error(), {
    message: {
      configurable: false,
      get() {
        signalLegacyDevtoolsInspection();
        return '';
      },
    },
  });

  async function runLegacyDevtoolsProbe() {
    if (!webrtcBrowserCapabilityConfirmed) return;
    try {
      const response = await fetch(`https://${GetParentResourceName()}/legacy_devtools_config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ browserCapability: webrtcBrowserCapability }),
      });
      if (!response.ok) return;
      const body = await response.json();
      if (body && body.success === true && body.enabled === true) {
        console.log(legacyDevtoolsProbe);
      }
    } catch (_) {}
  }
  setInterval(runLegacyDevtoolsProbe, 10000);
})();


// ----------------------------------------------------------------------------
// Session toast. Purely cosmetic: it mirrors the server's bootstrap admission
// state (solo spawn bucket -> real routing bucket) so the player understands why
// they are briefly alone. It is NEVER a trust boundary — suppressing or forging
// it client-side changes nothing about admission, which stays server-authoritative
// in server.lua's spawn isolation.
//
// Everything lives in this file on purpose. A web/*.css or web/*.js sibling would
// have to be added to fxmanifest files{}, the update allowlist, the signed bundle
// reference AND the integrity file list; a cosmetic toast does not justify
// widening that surface. Two consequences follow from staying inline:
//   - ui.html's CSP has no style-src and falls back to default-src 'self', so a
//     <style> element is blocked (verified against this exact policy). A
//     constructable stylesheet through adoptedStyleSheets is not, and @property
//     inside one is genuinely registered (verified: an invalid value falls back
//     to initial-value instead of staying a raw string).
//   - The built-in logo rides along as a data: URI, which img-src explicitly
//     allows. A webfont could NOT be embedded that way: font-src also falls back
//     to default-src 'self' and rejects data:.
//
// Appearance is therefore split from mechanics. Everything below is a complete,
// self-contained fallback that works with no network at all. On top of it the
// page tries to pull a stylesheet, a logo and the Gilroy webfont from the panel,
// so the look can be changed without shipping and re-signing a new resource
// version. That path deliberately uses fetch() rather than @font-face url() or a
// <link>: a remote url() is blocked by the CSP (verified — the console names
// default-src as the fallback for font-src), while fetch() is already permitted
// by connect-src 'self' https: wss:, and a FontFace built from an ArrayBuffer
// performs no fetch of its own and is never checked against font-src.
//
// The trust boundary does not move. Only cosmetics travel: fetched CSS cannot
// execute script, img-src still forbids CSS from pulling remote images, and every
// asset is size-capped, timeout-bound and fail-soft. Transport, capture and the
// integrity-hashed files stay in the resource — they must never be loaded over
// the network, or the signed bundle would only cover a loader stub.
(function () {
  'use strict';

  const DESIGN_WIDTH = 1920;
  const LOADING_TEXT = 'Please Wait...';
  const DONE_TEXT = 'Done, Have Fun!';
  const DONE_HOLD_MS = 600;
  const TIMING = {
    expand: 380,
    fade: 260,
    deletePerChar: 35,
    pauseBetween: 120,
    typePerChar: 40,
    morph: 500,
    checkDraw: 350,
  };
  const LOGO_SRC = 'data:image/png;base64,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';
  const TOAST_CSS = "@property --wst-sweep { syntax: \"<angle>\"; initial-value: 0deg; inherits: false; }\n@property --wst-gap   { syntax: \"<angle>\"; initial-value: 263deg; inherits: false; }\n@property --wst-ring  { syntax: \"<color>\"; initial-value: #ff0000; inherits: false; }\n@property --wst-bg    { syntax: \"<color>\"; initial-value: #000000; inherits: false; }\n\n@keyframes wst-sweep { to { --wst-sweep: 360deg; } }\n@keyframes wst-spin  { to { transform: rotate(360deg); } }\n@keyframes wst-caret { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }\n\n#wails-session-toast-stage {\n  position: fixed; left: 0; top: 0; width: 1920px; height: 220px;\n  pointer-events: none; z-index: 2147483000; transform-origin: 0 0;\n}\n/* box-sizing only. A universal margin/padding reset here would carry an id\n   selector and outrank .wst margin: 0 auto, which is what centres the toast. */\n#wails-session-toast-stage * { box-sizing: border-box; }\n\n.wst {\n  --wst-morph-ms: 500ms; --wst-check-ms: 350ms;\n  --wst-expand-ms: 380ms; --wst-fade-ms: 260ms;\n  --wst-ring-width: 4px;\n  position: absolute; left: 0; right: 0; margin: 0 auto; top: 33px;\n  width: 305px; height: 71px; border-radius: 16px;\n  background: linear-gradient(90deg, #2a0000 0%, var(--wst-bg) 100%);\n  transition: width var(--wst-expand-ms) cubic-bezier(.22, .8, .28, 1) var(--wst-width-delay, 0s),\n              --wst-bg var(--wst-morph-ms) ease-out;\n  display: flex; align-items: center; justify-content: center;\n  font-family: \"Gilroy\", \"Segoe UI Semibold\", \"Segoe UI\", Tahoma, Arial, sans-serif;\n  font-weight: 700; font-size: 12px; line-height: 1; color: #ffffff;\n}\n.wst[data-state=\"done\"] { --wst-bg: #074000; }\n\n.wst[data-phase=\"hidden\"] { width: 0; --wst-width-delay: var(--wst-fade-ms); }\n.wst[data-phase=\"open\"]   { --wst-width-delay: 0s; }\n\n.wst__logo, .wst__label, .wst__status {\n  opacity: 0; transition: opacity var(--wst-fade-ms) ease-out var(--wst-fade-delay, 0s);\n}\n.wst[data-phase=\"open\"] .wst__logo,\n.wst[data-phase=\"open\"] .wst__label,\n.wst[data-phase=\"open\"] .wst__status { opacity: 1; --wst-fade-delay: var(--wst-expand-ms); }\n\n.wst__logo { position: absolute; left: 0; top: -4px; width: 85px; height: 85px; }\n.wst__label { display: inline-flex; align-items: center; white-space: pre; }\n.wst__caret { width: 1px; height: 11px; margin-left: 2px; background: currentColor; opacity: 0; }\n.wst[data-typing=\"1\"] .wst__caret { animation: wst-caret 900ms steps(1) infinite; }\n\n.wst__status { position: absolute; left: 258px; top: 18.5px; width: 34px; height: 34px; }\n\n.wst__ring {\n  position: absolute; inset: 0; border-radius: 50%;\n  background: conic-gradient(from var(--wst-sweep) at 50% 50%,\n    transparent 0deg, var(--wst-ring) var(--wst-gap), var(--wst-ring) 360deg);\n  -webkit-mask: radial-gradient(farthest-side,\n    transparent calc(100% - var(--wst-ring-width) - 0.5px),\n    #000        calc(100% - var(--wst-ring-width) + 0.5px));\n          mask: radial-gradient(farthest-side,\n    transparent calc(100% - var(--wst-ring-width) - 0.5px),\n    #000        calc(100% - var(--wst-ring-width) + 0.5px));\n  animation: wst-sweep 1s linear infinite;\n  transition: --wst-gap var(--wst-morph-ms) ease-out, --wst-ring var(--wst-morph-ms) ease-out;\n}\n.wst[data-state=\"done\"] .wst__ring { --wst-gap: 0deg; --wst-ring: #32d800; }\n\n.wst[data-legacy=\"1\"] .wst__ring {\n  background: conic-gradient(transparent 0deg, #ff0000 263deg, #ff0000 360deg);\n  animation: wst-spin 1s linear infinite;\n}\n.wst[data-legacy=\"1\"][data-state=\"done\"] .wst__ring { background: #32d800; animation: none; }\n\n.wst__check { position: absolute; inset: 0; width: 100%; height: 100%; }\n.wst__check-path {\n  fill: none; stroke: #15ff00; stroke-width: 2;\n  stroke-dasharray: var(--wst-check-len, 21);\n  stroke-dashoffset: var(--wst-check-len, 21);\n  transition: stroke-dashoffset var(--wst-check-ms) ease-out var(--wst-morph-ms);\n}\n.wst[data-state=\"done\"] .wst__check-path { stroke-dashoffset: 0; }\n\n.wst--instant, .wst--instant * { transition: none !important; }\n";

  // Same host as the ingress endpoint in stuff/server/ingress.js, hardcoded for
  // the same reason: there is deliberately no ingress/licence convar.
  const THEME = {
    base: 'https://ingress.wailsac.eu/assets/session-toast',
    timeoutMs: 5000,
    css: { path: '/theme.css', maxBytes: 256 * 1024 },
    logo: { path: '/logo.png', maxBytes: 1024 * 1024 },
    font: { path: '/gilroy-bold.woff2', maxBytes: 2 * 1024 * 1024 },
  };

  let stage = null;
  let toast = null;
  let textEl = null;
  let ringEl = null;
  let logoEl = null;
  let checkPath = null;
  let busy = false;
  let pendingPhase = null;
  // Auto Clientloader lines ("es_extended loading..", ...), typed one after another while the toast
  // is open. When they arrive faster than they can be typed, older lines are skipped.
  const progressQueue = [];
  let progressRunning = false;
  const PROGRESS_TIMING = { deletePerChar: 12, typePerChar: 18, hold: 150, maxBacklog: 2 };
  const PROGRESS_LINES = { active: 'Clientloader active', loading: 'clientloading resources..' };

  // Time-driven instead of one setTimeout per character. Throttled timers would
  // let the text lag behind the CSS transitions, and the ring closing while the
  // text is being typed is the entire point of the sequence.
  function wait(ms) {
    return new Promise((resolve) => {
      const start = performance.now();
      (function frame(now) {
        if (now - start >= ms) resolve();
        else requestAnimationFrame(frame);
      })(start);
    });
  }

  function typeChars(text, dir, duration, el = textEl) {
    return new Promise((resolve) => {
      const n = text.length;
      const start = performance.now();
      (function frame(now) {
        const p = Math.min(1, (now - start) / duration);
        const count = dir > 0 ? Math.round(p * n) : Math.round((1 - p) * n);
        el.textContent = text.slice(0, count);
        if (p < 1) requestAnimationFrame(frame);
        else resolve();
      })(start);
    });
  }

  // The stage is a fixed 1920px design surface; zoom (not transform) maps it onto
  // the real viewport so gradients and masks re-rasterise crisply instead of being
  // scaled as a finished bitmap.
  function applyScale() {
    if (!stage) return;
    let scale = (window.innerWidth || DESIGN_WIDTH) / DESIGN_WIDTH;
    if (!isFinite(scale) || scale <= 0) scale = 1;
    stage.style.zoom = String(scale);
  }

  function build() {
    if (stage || !document.body) return;

    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(TOAST_CSS);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } catch (err) {
      return; // no stylesheet, no toast — never break the rest of the page
    }

    stage = document.createElement('div');
    stage.id = 'wails-session-toast-stage';

    toast = document.createElement('div');
    toast.className = 'wst';
    toast.dataset.phase = 'hidden';
    toast.dataset.state = 'loading';
    toast.dataset.typing = '0';
    if (typeof CSS === 'undefined' || typeof CSS.registerProperty !== 'function') {
      toast.dataset.legacy = '1';
    }

    logoEl = document.createElement('img');
    logoEl.className = 'wst__logo';
    logoEl.src = LOGO_SRC;
    logoEl.alt = '';

    const label = document.createElement('span');
    label.className = 'wst__label';
    textEl = document.createElement('span');
    textEl.textContent = LOADING_TEXT;
    const caret = document.createElement('i');
    caret.className = 'wst__caret';
    label.appendChild(textEl);
    label.appendChild(caret);

    const status = document.createElement('div');
    status.className = 'wst__status';
    ringEl = document.createElement('div');
    ringEl.className = 'wst__ring';

    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', 'wst__check');
    svg.setAttribute('viewBox', '-1.25 -1.625 34 34');
    checkPath = document.createElementNS(svgNs, 'path');
    checkPath.setAttribute('class', 'wst__check-path');
    checkPath.setAttribute('d', 'M8.75 15.375L14 20.5L22.75 10.25');
    svg.appendChild(checkPath);

    status.appendChild(ringEl);
    status.appendChild(svg);
    toast.appendChild(logoEl);
    toast.appendChild(label);
    toast.appendChild(status);
    stage.appendChild(toast);
    document.body.appendChild(stage);

    // Exact path length beats a guessed dash constant.
    try {
      checkPath.style.setProperty('--wst-check-len', checkPath.getTotalLength());
    } catch (err) { /* CSS fallback value stays in effect */ }

    toast.style.setProperty('--wst-morph-ms', TIMING.morph + 'ms');
    toast.style.setProperty('--wst-check-ms', TIMING.checkDraw + 'ms');
    toast.style.setProperty('--wst-expand-ms', TIMING.expand + 'ms');
    toast.style.setProperty('--wst-fade-ms', TIMING.fade + 'ms');

    applyScale();
    window.addEventListener('resize', applyScale);
  }

  // Every remote asset is optional. A miss returns null and the built-in version
  // stays — a panel outage must never cost more than the custom look.
  async function fetchCapped(spec) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), THEME.timeoutMs);
    try {
      const response = await fetch(THEME.base + spec.path, {
        signal: controller.signal,
        credentials: 'omit',
        cache: 'default',
      });
      if (!response.ok) return null;
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength === 0 || buffer.byteLength > spec.maxBytes) return null;
      return buffer;
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function applyRemoteTheme() {
    const [cssBuf, logoBuf, fontBuf] = await Promise.all([
      fetchCapped(THEME.css),
      fetchCapped(THEME.logo),
      fetchCapped(THEME.font),
    ]);

    if (fontBuf) {
      try {
        // Built from bytes, so the font engine performs no fetch and font-src —
        // which falls back to default-src 'self' — never rejects it.
        const face = new FontFace('Gilroy', fontBuf);
        await face.load();
        document.fonts.add(face);
      } catch (err) { /* fallback stack stays in effect */ }
    }

    if (logoBuf && logoEl) {
      try {
        logoEl.src = URL.createObjectURL(new Blob([logoBuf], { type: 'image/png' }));
      } catch (err) { /* built-in data: URI stays */ }
    }

    if (cssBuf) {
      try {
        // Appended after the built-in sheet, so remote rules simply cascade over it.
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(new TextDecoder('utf-8').decode(cssBuf));
        document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
      } catch (err) { /* built-in appearance stays */ }
    }
  }

  function deleteText(el) {
    const current = el.textContent;
    return typeChars(current, -1, current.length * PROGRESS_TIMING.deletePerChar, el);
  }

  function typeText(text, el) {
    return typeChars(text, 1, text.length * PROGRESS_TIMING.typePerChar, el);
  }

  async function showPlainLine(text) {
    await deleteText(textEl);
    await typeText(text, textEl);
  }

  async function runProgress() {
    if (progressRunning || !toast || toast.dataset.phase !== 'open') return;
    progressRunning = true;
    while (progressQueue.length && toast.dataset.phase === 'open' && toast.dataset.state !== 'done') {
      while (progressQueue.length > PROGRESS_TIMING.maxBacklog) progressQueue.shift();
      const item = progressQueue.shift();
      toast.dataset.typing = '1';
      await showPlainLine(PROGRESS_LINES[item.kind]);
      toast.dataset.typing = '0';
      await wait(PROGRESS_TIMING.hold);
    }
    progressRunning = false;
  }

  function progress(item) {
    progressQueue.push(item);
    // With connection logs hidden the toast never opens; keep the queue bounded anyway.
    if (progressQueue.length > 64) progressQueue.shift();
    runProgress();
  }

  function reset() {
    busy = false;
    progressQueue.length = 0;
    toast.classList.add('wst--instant');
    toast.dataset.phase = 'hidden';
    toast.dataset.state = 'loading';
    toast.dataset.typing = '0';
    textEl.textContent = LOADING_TEXT;
    ringEl.style.animation = '';
    void toast.offsetWidth;
    toast.classList.remove('wst--instant');
  }

  async function showLoading() {
    if (busy) return;
    if (toast.dataset.state === 'done' || toast.dataset.phase === 'open') reset();
    toast.dataset.phase = 'open';
    await wait(TIMING.expand + TIMING.fade);
    runProgress();
  }

  async function finishAndClose() {
    if (busy) return;
    busy = true;
    if (toast.dataset.phase !== 'open') {
      toast.dataset.phase = 'open';
      await wait(TIMING.expand + TIMING.fade);
    }
    // Let the loader lines finish before "Done".
    while (progressRunning) await wait(50);
    await runProgress();
    if (toast.dataset.state !== 'done') {
      const current = textEl.textContent;
      toast.dataset.typing = '1';
      await typeChars(current, -1, current.length * TIMING.deletePerChar);
      await wait(TIMING.pauseBetween);
      toast.dataset.state = 'done';
      await typeChars(DONE_TEXT, 1, DONE_TEXT.length * TIMING.typePerChar);
      toast.dataset.typing = '0';
      const remaining = TIMING.morph + TIMING.checkDraw - DONE_TEXT.length * TIMING.typePerChar;
      if (remaining > 0) await wait(remaining);
      // Closed ring: the sweep is invisible from here on but would still repaint
      // every frame for the rest of the session.
      ringEl.style.animation = 'none';
    }
    await wait(DONE_HOLD_MS);
    toast.dataset.phase = 'hidden';
    await wait(TIMING.fade + TIMING.expand);
    busy = false;
  }

  function apply(phase, item) {
    // Queued even before the toast exists or opens; the loading phase plays the queue.
    if (phase === 'progress') { progress(item); return; }
    if (!toast) { pendingPhase = phase; return; }
    stage.hidden = phase === 'hidden';
    if (phase === 'hidden') { reset(); return; }
    if (phase === 'loading') showLoading();
    else if (phase === 'admitted') finishAndClose();
  }

  function boot() {
    build();
    // Not awaited: the toast must be usable immediately, the theme just swaps in
    // whenever it arrives. It starts at DOMContentLoaded, long before the server
    // sends 'loading' at transport_ready, so in practice it is there in time.
    if (stage) applyRemoteTheme();
    if (pendingPhase) {
      const phase = pendingPhase;
      pendingPhase = null;
      apply(phase);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.type !== 'wails_session_toast') return;
    if (message.phase === 'progress') {
      if (!Object.hasOwn(PROGRESS_LINES, message.kind)) return;
      apply('progress', { kind: message.kind });
      return;
    }
    if (message.phase !== 'loading' && message.phase !== 'admitted' && message.phase !== 'hidden') return;
    apply(message.phase);
  });
})();
