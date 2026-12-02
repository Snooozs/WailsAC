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
  // Every send waits for the control queue, and every control frame and every packet ends in a NUI
  // fetch to Lua. A fetch Lua never answers used to stop the whole client->server channel without an
  // error: the server only saw heartbeats stop and dropped the player ~15 s later. Bound both waits
  // below that, so the hang reaches the server as a named status (control_failed / send_failed).
  const NUI_CALL_TIMEOUT_MS = 12000;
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
  let controlInFlight = 'idle';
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

  function withNuiTimeout(promise, label) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout:' + label)), NUI_CALL_TIMEOUT_MS);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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
    await withNuiTimeout(nuiCallback('secure_transport_packet', {
      sessionId: active.id,
      eventName: active.c2sLanes[laneIndex],
      frameJson,
      delivery: data.delivery === 'latent' ? 'latent' : 'reliable',
    }), 'packet:' + data.messageType);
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
    controlInFlight = message.t;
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
      .then(() => {
        controlInFlight = statusCode === 'init_failed' ? 'init' : 'decrypt';
        return withNuiTimeout(Promise.resolve().then(operation), statusCode === 'init_failed' ? 'init' : 'control')
          .catch((error) => {
            const message = error && error.message ? error.message : String(error);
            throw new Error(message.startsWith('timeout:') ? 'timeout:' + controlInFlight : message);
          });
      })
      .catch((error) => reportStatus(statusCode, error && error.message ? error.message : String(error)))
      .then(() => {
        controlInFlight = 'idle';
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
  const LOGO_SRC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKoAAACqCAYAAAA9dtSCAAAaJ0lEQVR42u2deZRdVZ3vP799zr11ax6SVOaJQMIUgowa7GCzhBAaUEC0bWgBW217iYo+1NW2771+vex+uJ62SKPdItIISisitjxABkXDFAghkJCBkBCGzKlUaq5777nn7N/74+xTOVQj0o8GQ9X+rHVXVd177ljf+92//fv99j7g8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8bysug8MOgQJACIj/SDwHI0dC3dNw6wUwPbsu8B+L52DkIpijoNfCB1ucqXp39RxUhO7nj+GzCroB7jwN2r27eg4qjLt0gtkFaxTUQvI1OKtulJg9nj8omWt+EGYqaARDCroKbj4JGnFhgPEfledgCQFuhc8paAX6MtF+GRaLd1fPwRYC7IWNCdRqUFZQBV0O1xwFdfljPZ6DIgSoQdlCkgl2AHZfDsfg3dVzsIUAMVTzPxX0Tvifc9yhgU9jeQ6WECCBWpYNyNy1CzZ9BOb5NJbnoAoBMjcd7a63wOWTXcjq3dXzBwsBfgJXjBZn5q7Zddtg5Xkwzbur5w8WAkx6ZRagFoMm7mJHue134eLWt7gEK97FPaNDgGEoV0Cr7pITba3m4thNcO97oeOtdlcvVh8CvCIE6IXqEOgQaDl1VE2caKuZu4rR/wNnl97ENFYmzAlgJrgY2ed2fQjAJDA7Yf0w1PZCrRu0z4m1klawNE5/uiyB6Gq45Z3Q9GaUYLMhvxXkevhYG4gv8/oQAIALYIaC7oHy3jRFpX2gg06sNURrI+4q5Sxj8BV4t3kT3DV7rOvgsgfg2z7z4BkRxS0uBHgZqttT0WpXGhLosLtkDhtBzUKioA/CtUdD6b+yBJt9gd4FzWoC/Y7IJb6X1ocAIyHADmR9D9RehtoLoM+D7gTdD9qfllpHxFqFpOxi10HY8xlY9F9Vgs3EWAI2wHIF/R+w1Jd3fQgAwAdghiK6BcrPps3W+hzoi6B7QbtHhQSRGC1D1bo01t3wd9k6rTc6VGev6Z/hshiqFdBPwPFerD4ESEMAMVdUEF0P1fWgz4CuA92SFgB0J2gP6LAJNAqLWkknXsmQc9du2HIpHPpG01jZ/c6FqQq6S8xQnzH6fjFzvVh9CMAkMC/C+hegtgpqj4I+ArraCXZTKhodLtZrH2jFBFpxDjsE1RhUTag/rm/+7JQ3UILNjm8H2Qlb+8Ukz0F5PVRPgYm+UvbW6eKgwjpxdIH9PCydDGETxG0IAlQAi1AGqiJ016oMixCJoQLU0vsXYxPYstroQ1H56lWw8gKYngD6nxRWdnwP6MNwXZNaUwPbC+G/BOG6RWIaEy/W8SdUgMQNqbfD9h/D52ZDqYxGAlgxdAH7gS6b0KOWYVV6kloqVBESwKoa1BaHkziaLub420yw/XvwkTaQ5D85c89yqnfBzwRogjAGGyCTbyjUPTYLConPsTIuK4MmVxl6BJ5pgPn7EHahYT/pTKne/WwhXRrQilCHUi9CIAZrkzSUEBOjahvQ4ma4/1Pw4fuhOxu2k9fxWiwwA4INsNdCR2+hjq1JHBWhOCDcd1GSLNsPNjvWMw4cdXQI8EVY2gphjMbGuaF1rroX2EWqugpKTQyDQEWVyIUCioZGpNgPlcPg9PtMsO8bYs4t5dz7970WA2yH5Am4qQVoDApRSxAWRaQyDXPG1+F79S5U8DnWNy8jdFCSxYcboX8u9P0RnN0LUQME/cCQE9CwE1wR6EWpAQmKfYUQFSCsQRyp2lNFLjrbyBFrVe99GaKsPKqv8UHZdJLXvVTMJ4bV1loLdeEQEr6c1Cqz0BMXgNwPv/VCHYdNQaNDAIX5u1KnDF9wtzUCEWlivsWJqlWEJqCoSqMLDQKgTgyJQGJtpS0IS5G1la+qXfr38KB1oo5fY/g/EuqeEtNvjQn7k9hsBXYAAzA8DxruhY//PVyfCVu9xsa+o2Y+aIBB0Jfgjkvgyl6IhtIJDQXAINj0GAadaIthkcZiA1EcpQ0rIsSAiGBEQDWsqI1Bw6Xw0dNgyir49W6IjfsG66jXIcA+SN6PHj1D7cLIBLFFzDBKAIU9MHw8XNBqglUrVDcHXqjjR6j5EOBZ6J8FvSfD2TshiiCIRuLTNB4ddE5WUUs5iRh016cpJEFQrKbyMSLGimgZqgvgnRfBJ8vwq8dgt+ZiYXLFCAvMhr4l8OdRWIzqICyrpR8oQ6EXqSwNCx+pmeCu1TbZGfrJ1fjqB85CgA4wv3IhwPNAD4QVoOouCXCYE+ww0Ak0uPtOQmhHaRIhUKVUqEOTGLEJMUT1UGwC7oavfhr+bivU8kN4liF4FzQ/Cv29EJch7AV2AnVhkT02sYNqo1lI6X+rnXc/bH09mQXPGGpcz/7hZ8OMH8C2DVB5GUq9bmKVuWoHQggMoNSR7shWS+NcpiE0AE0oDUGBWlIbmXAV0/RSNAlKe+GFL8GZN8Jz+cmUuknbBmT5XGFJlxJX0XAQ2CvC9jTbYIF4ngn5W2H6b5N4nxfrOBj6R4cAm6B/DvS+E87uhqgCQXlkeIcy0O8cNnYiToAWhG7StFVdsR4r0Je6KZoeIwbCQYiaYeKF8OnDof8ReGIANHCCrgFHQPUE5LwyWguRsJZ7nhhkGBQh+BORy1ao/ecu584+Zh0nS4HyIcCv4Rlg/lZgP4RV95ZKIrykltAJNnLhQNGJuE0MM+sa0MogBSeeiblqVSH93QYQT4Xiy/DU5+Hcn8H2LI21FCbdCbv3wnA/NERgai7c2O1yvIMQd0AYwrovwnE7oOYLAuNozVo+BLgBtq1HKkNCaR+wTxUBGkSwCPViqInQk9QYEiFRZaIYiiitqjS51FUINLvHLjoxFtPboklQbASug0u/BDf1gralTSr76qGjNy08xNU0YxDGIqZL1exNxRpNgOIg3H8FnNnrq1djf+h/tRBgHtJ7hnB2lxJV0KAfaDaGRjEMAfUiVFAqQEkMPapYN/z3OufrcU4YuUsW61bT5woqYKtQe09YvOA8tUs2wV0bYPhxuD6EbZNh2kyY1gxhACZApE1MpUPEChoOQ3UKLDgRZt0Pv4h99Wr8rALOhwDL4ZmayPx1qgyICZvCAi/VIleGVYacOzaLITCGPUnihJgKth5oTZtNaHaXJueydcBUE9CmlrDYUOmoVUqilm+onv9N+MVeZ44nQ9PZsGQJfHw+vL8NwaLsTDMC0SAMz4S2FSL/65Oqf5vlaX3MOg6Wq2chwDkw47uwbS1UusWUdqklAkIT0m3jA6VUEfpUKTvhxs5BJdfk0uJE2+LSWrNMQKcYijYhVstEJK4TMQ1qzX6IVsO/3QU33AMrt6ZmzCwIzxI58izMn5+kyaWtMHHI5XvbgZvho/8N/tVXr8bRvgpZyfPb8NkPibl6FUTPqS3ucEM3udbBWi7firtfkqt+FZyAM4c90QSUVJlgAtQmRGopuuMCiEpQLAFFEYYQXkQffhS57l61v3wc9qkT+2kw5Vx437vh41Ph+DbgG/CnV8JPxAt1fAg1HwI8CGsMHP4isA3CbW6WnzWtRE6cmhNpLSdWnEjrSDe6mipCI8L0sEB3rcp0l4KyLjQoglWIS2IsUBS1pkjaezAI29aK3PBL1Vt+BVu6XIhwHDSeDSdfCF++Ab5yLTxmfY51fOxUM7oQsBoqz0LpRSdUm2s0qQMG3PVJ7jY74qZCFR2pZs2WtHgQqjLJCXTYPY7JfVkKqUDjVpG4CTGoLU4Sk/YihEX7dFy95V7V798Djz+TPj0zIdzhXlqWCfDZgDE063+tLMB02H8MnLMnNdAgq9lnE6NBN6tPcs6aVZsaxYw47KC7bcBlB8pAe6FEFeh3MXAmrFgkKzAYICwLwbCI7YJal5haxcaFZtVjFsOll8LfXAxnHi0Sd8O2fqgMpRvCjbh68HtaDr2jvs3fiKSTFXMPrCnD4euBAZGwS5XECW7YDfeZkwa5XoDYCTI6sPYKA9QhLAhCUCWxMUeIsE+hQwREEGupoiOTs3r3mFV3/xBsyT1lPRQ7wbS5OLgHXlgHP3gIbn8QNm1KH2LkPXmxjsFN6rIQ4CyY8R3Y9gRUXoLSDueQ5dyQz4GE/ismWJH7vQiEpC2BRVUKAsOqtABHF+rojmsc39jGusoge+OIenefrIQbAy0iVFRHVgjUuy9ICeIWiBvSDdiKc0VoUWUo7V346Uq4+Tew8hHoMz6NNTZ3U8zE+k349BlwzQqIdkHxJaDPCaiUyxZUcykqk0v2h0BBUp+uaho5FoAGhPYgBBtTHxToszHDNs0G2FyIEbvm7QChV+1IjBU5J1WgPQgRxQ7bOG4C2wal2WkbIdOBb8Gf/APc/buaub1Qx0AI0OZCgAocvhLYCGGfO6Yh61l1Qq3lXNY6oZVEbJx2Qpk4d1wpFxerO7YAFBDqjKHHJmTNKwkwp1DHkE0YSOIRAZfc89SABjFppUyVEGwj2IkQzwdOhNLVcPL3YOV4F6uM1RliAiyD6dfA9uVQeQZK3W7W3udEVslNpvLJ9xAoIZi0qhXFYBLX9JKJtf9V8rnF3CQtv9lFVlwouvvXIxQEBlXpEENRhH02Gckg1KfpNnsIRGdC6asw/2eweTyLdUzum5AJ5TkYmAX7j4NzdkGkEChChQMzFnV5z8KBCpUtgAzCkwZ2zIFZpbQzKgZim7YCirjHUCfwyE3U8vnZWu73fA9BPlbuRdmvOlKMqLjbhkAGwAxC7c/gMy/Cdc/D4HhtFZSx/sbawfwU1nTD4ZtJCwED7p9dQLACZdURcden3U22Hrauhj+NYHAJ/MNE+MAg6UK+LqiUIbRudUHyKpWufBhywF2FxN1q3PXhqDJq9joC59ztEJ8I5hTo/xzMXg3947EJW8b6cJEAZ8D0f4Ttj0NlI5SGs7ynphOmQbWUnHhK6WTHTgTTCdEP4fCH4IWF0HEyXDgH/lph9g5gO9g+iON0GbZJDjROv2KmbkZyo0KEvkKUWbHA5v4mJ+J6YCLEp0C4AJ7/HBy1BarjTaxjesukzJ22wMBhsP8dcM52iPZDMDgy1OrIt7XgJlodIO1OrBfBFQk8cA9sWg1ProV/SuDfZ0DjLFjUCkECUjsQCZjRryHJFwdGOW/swoE4d3t2fHLgdtMDURNMeh+89xG4sR90PBUFgvEybDwBqz4AFzTCpP1gh5wDSk5QRSfURifWZtB2kdqZ8LESbHgYNgynW1/ufhR+3gXXtMPmQ2BhJ0wM01jWWqhJ7sw/mSANMjJpS0a5bvIqJd3sdpfbDfog6oDZS+HoB+GnlXFUwQrGy7dxCHQX3HEBXNkFUR+EQ24CpG6IzVJPzS7tBEgJgoIJKsvgw9Ng933wZKbAvVBZC09thGuB22dA40w4tmGUywoYGeWir4xLZcR587FtXshptUyCfVCZCgtPhYm/hbuTcdKEPS6EmoUAm2FgHnQfC+duT9NOQT5HKgda+Eacz83UwwHVymnw/oWgd8HyrCig6SxdX4Q9T8LP98O32uC5OXD0JJgUgFGwAlWTurjk97TKN6JIbjMNmzuGXN41gnAXVI4UWXySSPQAPGy8UMdeCPAkrDoPLmiASfvAZgl9O7Kh2oGhOXMy14EV9kLl3XD6KdB5N/xyOPcBZkNwd9q59fQWuNakLluaAse1QJiAWIgC0HDUuavyQ73N/cycOHNZ98UKu0SGFyNnzkVffDRtbxzTIcC4EmqQDvXaBXd8EK7cD1G/SzFpbvKS5IRSyyXZLYQ9UDke3nUWLLwHbu8DG77KsF1Oz+yyZw38oheuboWNU+Ho9nRPDKOIBamaNCyQkR0MRUa2D7JAKIZADIpiRCgEBcQYBqwtvIQOvwsu7ISVT8GWsZxjHVdCzWcB5kL3cXBuD0Q1CKq57SXjnJu9yorRcBAqR8HC8+G0B+CWvZCEufvkT9CmQA9Un4M1L8C3LdzWAaUOOM6kuVjRXMbggLOmDTHGlVhVBDEBKNTUkqTOWtgJlT+GS+rSBYc7x6pYx91iyHwh4EewZjccvg7ohdDtH0VtpHsqXePU7CZaWWveRGA6RPOgWIFnL4STnkhbV183k6F5KpzbBF82cGQvEIlQdfu6pu5qUmdVixFDaAxqLapKKBCo0gB2FkRLofTvcOiv4fmxmGOV8Vo3doWAad8U2fG4mHi3WjsA4R5VY51gxaWrWp1Qs+2BWkm3B5oE0UwoFmHPJbDwPuiSUQ48ukoluTQU6eOaSXBEE1wRiFysSnEYdc6aVrJGV7vy/QUlERoUOw2N3wvmxzBjFewZa2KV8by0IQGugkvOhBu3AH0moNsmla40z0qQ5kXDGphmiAppjtQ0QbEebCvETRDPhKZ6sDvgPjc5MpqGE0kF4ghMBIUhoB9q7hwEdd1Q2C/S06u6L4bOAPljQcMCQmhMGKsaN8xbTZ87NKMyBlk1rR7i2WDeDb03w5xnYWAsbXQxboVqRFBVZs+cGV44efIpzatXH3aotRdPFTm1T5XdaWxZGXBiVTBZ40olV8UidVrbkop5xDFruRUD5dwiw2FGmk7SDqygwG53oozygYmbFYjD9HlMAQkVpQqxpoeENs0ikOTKsPUQHwrhCbD5+7BwW5oSGxNiHbdnnQnCEGst57zvfXM++bWv/c2+o49++ukJE35479q1X5ss0rMIjjoWWg+BYCrIVKhMBmaCmeJczBxokpYy2P2Q7Aa7F+wed8n+3ucu+8H2p45ta2DLam3NOWYAxq3vkqJIYBAJ0vVUTxlYOxHmZ7uxSLp9UOS+PMaFBmYg7RLrPA3esxFuGhojpdZxK1RjDNZarrzyyg+etmTJZxYsWPBH9z/88E0/fOKJzXfB8vvh6t1w2wyoLoJjj0BKc0xoGtXSAZUZCK0uDer2rhJXQjXVdKg3ro/VuIaV7FxvI9drKjhjUoGa7EQaJtvGHdEGkDYY2gTvGYRrGmHjZJjSCbMaRonWLQosDEDUCHNPhSOfhtuqY2DoHPfn8TrhhBM6aknSVayrK/7FRz/6DaMKIvSCfQr2/hvc+0v4+h4xd0/AFheIWTQdDVvC0DQBraqVBjAlkCLpDivFnNu2kvYONAKTXS8sI1u6H9iUrZBbLVscWTWAtEBtLnTOBp6AO3fB0zvg+xX4Tiusnw1TZ8KsNidaIA7SMxhWZ8OixdD+KNxj3+ZiHdd7dYmLUydMmCCdnZ3FjRs3VrPr8jnU/LB5IjSeJ3LqYtXzFsKlLa6/tRuJu1HbD2EZzLBb9Rq59Fa2HeW+XGEhyu3hyqimFM0tm5kBldOgdC3MewC25t9DE8ghMOlwWDYd/iqEk7PdtuthcDE0vQxf+Ap8/e28UHDcbyqXhQB54f6u87Pml4F8+QtfWFx76KGk87HHZi4z5ouHWT2xCuxB6YVoOC2nhkNpl/7I5Gkot2tLtmx7MDeDzxcOsjO5zIT4uDQu3nAhHNufNrr8hy9RM8hRMOlYWHYofGoynNgEHAX8BC7+7/Cjt+vkatwP/aqaninFmFcVKblyahAEiCoLjzqq9NOf/3zrvz7wwFf/cd26FT8KgusftfZfKrB1Mhw2BelsEAkEJE5jx6SW1vklc4dazt3yHVDZPq1t7veO9GKA+ASY1gHP3wdrzajqGc6dt8PQKlizAq7fCd+ph/XtMPESuKIRNtwHG/zQP9YzBUGAqnLrrbdeuWzZsi+d8s53zlr3zDPlvNNOAHMqzDkd/uwYuLwdJu8DXgoCeq2NKqomSsuwDObCgPySlmZgUm4d1xRXYJgD0WFQPAPaVkDf6KS+5P6hdpTTngITL4aL74U7b4bN3lHHgftu3bp1zY4dO37zm+XLXxocHlYjMhIeDIFuhJ674MF74eptcFuLSG2itZ2zYWKj69YSqLjh2xRy4YXkQoNpaamVRjdJK0HSDsEJcPgP4Cf6O9xfc04rzmm3wPDt8NgO6C2/DcNU76hvwgdqcuFCxidPP31Ry6pVUxb19HxogchlqLI/nWDZbojKaa9BWMtVzTpJN6PISral1B0rc6D0BTjl6/Do6ymV5sODxM/6x9cETERIkuT3Vr9ElZa2NvnFHXf805IlSy4HOEGk8SzVJWeJuXyO2rMiYAfCS2g8mC4YzFJNNDtXneGctQFsU1qhGjwepmxNl7287gnS23U/Kz/0/3+GAL9r4jW6+pVYy19+4hPHGpH4/95555owDNlubW05bPkBessKuEaRNdPRGUfCrMkQNBgjJZE4VI0LIA0gjW7zjELaFph0QNM8CG6BB/zOf5437LwA559//rR3vOMd9dl15lUcognkTJjyLfjUQ7BqM+gm0BWgv4Xqaqg+D8lO0B7QPigr6IdhznhwHD/0HwTx7OjY8ZT581veI3L8vE2bTjpF5PPtqp1Zo0sAlRKERRez7oUNC+HYXmeqfiNgzxty1sxdX0u0xSD1xZtuuukvly5dOhFgThCEH4eFd8G39jsXVdAq6CD0Keh34WIfx3nesnIuwMyZM4NVK1fe3FhX9x+EdyTU/TUsXgk3Z4JVUDVGF4s0e7F63rJ4dsGCBcUbb7zxYy0tLSKSrpsKXiVGOwkar4JlG+DOBGpb4IHGUUl/j+ctE+7onoNw1HVF4PKFC4/5zYwZ37wE5okTtsfzpocAvy+eBQjc2VoKhQIrVqz43lVXXbWs5HK3Y/KL66XBQZejzbq5XvM4EWLg2EWLGhtLpY4nHntsbQUQY7xQPQff5GvO3LntLe3tU/Z2dw/6T8Xj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/F4PB6Px+PxeDwej8fj8Xg8Ho/H4/GMTf4fgyPrFWUDUUUAAAAASUVORK5CYII=';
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

// === WAILS INGAME ADMIN PANEL (browser) START ===
// The in-game admin menu (F10). Lua sends everything it shows as `wails_ingame` messages and forwards
// what it asks for to the server, which checks the admin and every action again. This page holds no
// authority: it only renders, and it signs its requests with the per-open token Lua gave it so another
// resource's NUI page cannot drive the callback. The page CSP has no inline styles, so every dynamic
// style goes through applyCss() (CSSOM) instead of a style attribute.
(function () {
  'use strict';

  const ASSET_BASE = 'https://wailsac.eu';
  const RESOURCE = typeof GetParentResourceName === 'function' ? GetParentResourceName() : 'Wails';
  const MAX_WATCH = 9;

  // === WAILS INGAME DATA START (scripts/build-ingame-data.mjs) ===
  // Generated, do not edit by hand. Weapons/vehicles: base36 model hash and name. Countries: ISO
  // code, name and rings of zigzag varint deltas of 0.1-degree longitude/latitude.
  const WIG_WEAPONS = "192lr37:Unarmed|1xd0fcu:Animal|2g7l1u:Cougar|16nc5wq:Knife|sqa4z5:Nightstick|lsehdf:Hammer|15hpr4f:Bat|ivsg3s:Golfclub|10twkcd:Crowbar|7hymwh:Pistol|qcozpg:Combatpistol|9o2zw9:Appistol|16n3ku3:Pistol50|5d126c:Microsmg|c6i9gr:Smg|1ukcogv:Assaultsmg|1h97ka5:Assaultrifle|10jz43c:Carbinerifle|1ckp66x:Advancedrifle|17kjfxg:Mg|zgx9b6:Combatmg|81ydmx:Pumpshotgun|xdehw8:Sawnoffshotgun|1qumqef:Assaultshotgun|17o1rf3:Bullpupshotgun|f2rz5t:Stungun|1ns9w1:Sniperrifle|3en4de:Heavysniper|e5n3fm:Remotesniper|193c2yz:Grenadelauncher|llcx92:Grenadelauncher Smoke|1dbwj3l:Rpg|67kv0f:Passenger Rocket|5d7am1:Airstrike Rocket|szfz66:Stinger|iiq939:Minigun|1515y2l:Grenade|c9nnx5:Stickybomb|1yei3ww:Smokegrenade|18k3h3y:Bzgas|a6imi8:Molotov|1oib5y:Fireextinguisher|elwql3:Petrolcan|1yefr3h:Digiscanner|1addfto:Gadget Nightvision|1xturg6:Gadget Parachute|fz6v6p:Object|11y9393:Briefcase|h5iqf:Briefcase 02|ijt12p:Briefcase 03|9xhhss:Ball|ke5p6r:Flare|w6db9n:Vehicle Weapon Tank|1wzl2n3:Vehicle Weapon Space Rocket|1lg00kg:Vehicle Weapon Plane Rocket|1ul6cej:Vehicle Weapon Player Laser|ktx359:Vehicle Weapon Player Bullet|jmew7i:Vehicle Weapon Player Buzzard|1858rfi:Vehicle Weapon Player Hunter|1quj2nd:Vehicle Weapon Player Lazer|pwy1m3:Vehicle Weapon Enemy Laser|1l2et8d:Vehicle Weapon Searchlight|1me8r5q:Vehicle Weapon Radar|1gzrbep:Vehicle Rocket|k887so:Barbed Wire|1yul5h7:Drowning|w11pqo:Drowning In Vehicle|12oxdrv:Bleeding|14pqmrf:Electric Fence|8x2x2g:Explosion|1l38i40:Fall|f2a8z0:Exhaustion|1knqhjy:Hit By Water Cannon|27rtkq:Rammed By Car|19cfa66:Run Over By Car|5nhes2:Heli Crash|1d59kr2:Vehicle Weapon Rotors|1q11o8b:Fire|1rqlaii:Animal Retriever|1g1i6gt:Small Dog|caov0x:Tiger Shark|1e4kf63:Hammerhead Shark|1xfldyd:Killer Whale|e91pzx:Boar|jxlp0x:Pig|j79lg1:Coyote|1vwzq1q:Deer|ft2x1a:Hen|1a7fitj:Rabbit|1qu0kuu:Cat|1kaia9:Cow|ucg001:Bird Crap|1xc6wjv:Bottle|1h81iya:Snspistol|1m9u7f2:Heavypistol|z9x2fo:Bullpuprifle|1hg71xp:Specialcarbine|11smdzo:Snspistol Mk2|tj0ogw:Marksmanrifle Mk2|nol9y2:Pumpshotgun Mk2|10uwdml:Bullpuprifle Mk2|15sek4n:Specialcarbine Mk2|1wsnh3y:Acidpackage|epbo12:Arena Machine Gun|rw9ya8:Arena Homing Missile|s67ka2:Candycane|7pdqrd:Pistolxm3|1yngpr8:Railgunxm3|2383wb:Snowball|165fk54:Doubleaction|rnk0ua:Hominglauncher|1cm5me9:Raypistol|jteslx:Raycarbine|1ejphev:Rayminigun|1khkl67:Revolver Mk2|1bjfs7n:Proxmine|qwy8ar:Gusenberg|14ooww7:Dagger|2a3q9w:Vintagepistol|zd47hh:Firework|1as7xjy:Musket|uc25jt:Railgun|1xbsyzx:Hatchet|1j9sjtm:Marksmanrifle|ga1odm:Heavyshotgun|1qrfjbg:Garbagebag|17lfxeu:Militaryrifle|obfc7g:Gadgetpistol|1lsn425:Handcuffs|c17xf0:Ceramicpistol|1fp5lyq:Hazardcan|e20fjx:Tranquilizer|1kjy5g:Combatshotgun|14dc424:Navyrevolver|r39oi1:Vehicle Weapon Player Savage|i5o6mp:Vehicle Weapon Nose Turret Valkyrie|19lbj1x:Vehicle Weapon Turret Valkyrie|zgsp3f:Vehicle Weapon Turret Technical|jts4ys:Flaregun|j3sh3s:Vehicle Weapon Turret Insurgent|1o69v7g:Knuckle|1p4jt7a:Marksmanpistol|2ua1pw:Combatpdw|1uh4fcr:Dbshotgun|1pf69jt:Machete|1oski1c:Machinepistol|ra0g8g:Compactrifle|12rbb2v:Flashlight|c7tmd9:Air Defence Gun|c2920x:Vehicle Weapon Turret Limo|1q4cym8:Switchblade|1hqu575:Revolver|1eb1vko:Vehicle Weapon Turret Boxville|tu7zt:Vehicle Weapon Ruiner Bullet|1ehbjf:Vehicle Weapon Ruiner Rocket|1th3qri:Vehicle Weapon Cannon Blazer|1kx7wi1:Battleaxe|58utkt:Autoshotgun|1ghalat:Minismg|1530f0l:Poolcue|6xvwf4:Wrench|22zr62:Compactlauncher|1fomoc8:Pipebomb|1oyx6rk:Combatmg Mk2|fwg6l8:Assaultrifle Mk2|xh9ck0:Smg Mk2|1xlde4p:Carbinerifle Mk2|1h8odlg:Pistol Mk2|2xk0bd:Heavysniper Mk2|fk5c08:Stone Hatchet|1m7zodn:Tacticalrifle|1oxvwnd:Metaldetector|uno4x8:Precisionrifle|1jd9vp0:Heavyrifle|6q9wv5:Fertilizercan|1ot12re:Emplauncher|jd8stv:Stungun Mp|5sqifp:Tecpistol|11fjhx:Snowlauncher|81a5ag:Hackingdevice|vtty4x:Battlerifle|1op16hx:Stunrod|13buipz:Strickler";
  const WIG_VEHICLES = "1ewojgx:Adder|l8687i:Airbus|ptd8cv:Airtug|jjbxvr:Akula|rnkycn:Akuma|1ydyqef:Aleutian|1sza491:Alkonost|copc4q:Alpha|19tzlgm:Alphaz1|jdjrh6:Ambulance|duu7hy:Annihilator|4vo1u1:Annihilator2|9b06z4:Apc|pm8nik:Arbitergt|2mtstv:Ardent|1f28m4p:Armytanker|1am2nzp:Armytrailer|17ye9cm:Armytrailer2|ihzqe7:Asbo|153la4p:Asea|154wedx:Asea2|13k3w1n:Asterope|1mrv9v5:Asterope2|af2fs4:Astron|1ad900f:Astron2|1tuner8:Autarch|101f9mn:Avarus|zzxcy8:Avenger|6rhnp1:Avenger2|1ryxdow:Avenger3|1xvuv5e:Avenger4|16t1m5a:Avisa|zmr6pv:Bagger|1sf2252:Baletrailer|1lnjzoo:Baller|2d3sk5:Baller2|v25elj:Baller3|ahjd9e:Baller4|7s2ese:Baller5|b0m9ps:Baller6|5y9df1:Baller7|1kr39zw:Baller8|1hswyxe:Banshee|ahanmb:Banshee2|1o45sr7:Banshee3|1lete8b:Barracks|hrmjej:Barracks2|afb1zj:Barracks3|1viavc5:Barrage|1x52e2t:Bati|1kacx7x:Bati2|xyfp68:Benson|c1n2qv:Benson2|u65sh9:Besra|l30uq3:Bestiagts|1fifl1:Bf400|imwp5y:Bfinjection|e2npig:Biff|1t8yw0n:Bifta|1yr0spb:Bison|y9phvp:Bison2|sruxi8:Bison3|e2ekp7:Bjxl|1f37jha:Blade|zu0mpl:Blazer|1y8ika1:Blazer2|1e11wua:Blazer3|1rqouvs:Blazer4|18q9lk7:Blazer5|1wj84na:Blimp|1ovps10:Blimp2|1txrfrr:Blimp3|1tbqq8v:Blista|h6m28q:Blista2|1p8uwjf:Blista3|ipwt3o:Bmx|8o1h2t:Boattrailer|uco04w:Boattrailer2|pgdjdw:Boattrailer3|hp0aww:Bobcatxl|1ba7bg6:Bodhi2|1yhjcss:Bombushka|gh7yq5:Boor|1260yju:Boxville|1v6by66:Boxville2|20fklk:Boxville3|7cg4u2:Boxville4|baay1t:Boxville5|1l3cnxd:Boxville6|1ak5pdx:Brawler|1tz396v:Brickade|18ygc43:Brickade2|1o7fvm9:Brigham|pmb5mh:Brioso|nn5s3d:Brioso2|923mm:Brioso3|1323ync:Broadway|b1yyw5:Bruiser|170i00u:Bruiser2|1195dzu:Bruiser3|zdmk2x:Brutus|13r9fl4:Brutus2|xpvt7m:Brutus3|1xwbv8:Btype|1l9uy78:Btype2|1p2ixoh:Btype3|1nqxvyk:Buccaneer|1i9qa88:Buccaneer2|1tzn35y:Buffalo|c6qdha:Buffalo2|3xk4la:Buffalo3|1os0s90:Buffalo4|2qt9rn:Buffalo5|v7asv1:Bulldozer|16z9rc1:Bullet|1crbuzo:Burrito|1k0to52:Burrito2|1676qqb:Burrito3|erptst:Burrito4|iq4azk:Burrito5|1n89rvm:Bus|d1lldn:Buzzard|cc3sv1:Buzzard2|1j5dpnx:Cablecar|iz2cuc:Caddy|1q4v2a4:Caddy2|1mb6jzv:Caddy3|1faad9p:Calico|v189k8:Camper|kqlvz7:Caracara|1cpw94s:Caracara2|ya0w2n:Carbonizzare|6p60w:Carbonrs|1y70nm3:Cargobob|qtgvtc:Cargobob2|n1z1f3:Cargobob3|xhzhvg:Cargobob4|1t74uk7:Cargobob5|63821u:Cargoplane|12n990h:Cargoplane2|fkq29q:Casco|lmlbm7:Castigator|x6v7vu:Cavalcade|1lytvqd:Cavalcade2|1i01cum:Cavalcade3|1lrw1zf:Cerberus|b8j1vt:Cerberus2|vkzi7k:Cerberus3|1jw7ej9:Champion|wy0cpz:Chavosv6|1iol1i8:Cheburek|1dchggw:Cheetah|3owt3h:Cheetah2|7snqaq:Cheetah3|1nkxtsz:Chernobog|41787:Chimera|5s59n4:Chino|1ciectf:Chino2|19rpslv:Cinquemila|6gbdhe:Cliffhanger|194e84w:Clique|1iu2ezl:Clique2|10bg685:Club|10qxwl0:Coach|ezshou:Cog55|bnehno:Cog552|5gv7uy:Cogcabrio|11gefs0:Cognoscenti|1p106ey:Cognoscenti2|1hqmgwm:Comet2|11kz7hp:Comet3|ptxdkp:Comet4|axu3z7:Comet5|16hhedg:Comet6|ivk2qg:Comet7|1r4mgit:Conada|17ldto2:Conada2|bao2x6:Contender|1sre47:Coquette|gqddsj:Coquette2|cz3yta:Coquette3|16fwbq6:Coquette4|12n44jf:Coquette5|23sv51:Coquette6|1mjsh8n:Corsita|a3fmsm:Coureur|7eyth1:Cruiser|5bjzmi:Crusader|1od9o83:Cuban800|1idma00:Cutter|n11ph3:Cyclone|6dv8hu:Cyclone2|t1aoz3:Cypher|x6el7y:Daemon|1bt4jbd:Daemon2|1ykucki:Deathbike|151q920:Deathbike2|1carqn0:Deathbike3|dlephs:Defiler|pc7qs1:Deity|oj1ibf:Deluxo|qboica:Deveste|l5n1ah:Deviant|1v2bf44:Diablous|tm7ske:Diablous2|1gbuvbd:Dilettante|rthjkg:Dilettante2|h36174:Dinghy|4ks7jg:Dinghy2|8fcbmy:Dinghy3|ecgtxy:Dinghy4|1itayq2:Dinghy5|ta0der:Dloader|zmvx7y:Docktrailer|1kee2fe:Docktug|1k4kzyd:Dodo|1c0b70:Dominator|q4msou:Dominator10|1jvxbkp:Dominator2|1ipiemr:Dominator3|1nndrg0:Dominator4|1cafqdr:Dominator5|1dmqrcr:Dominator6|722kuw:Dominator7|c6lfre:Dominator8|1rqfee9:Dominator9|1mbu7bm:Dorado|17e8rk8:Double|bcpgjz:Drafter|1mbq2zq:Draugur|7kkjp8:Driftchavosv6|1arvqwj:Driftcheburek|49o3cx:Driftcypher|1jhp4kh:Driftdominator10|dkvhgo:Drifteuros|1ajzwdj:Driftfr36|1w10jce:Driftfuto|1dpjh46:Driftfuto2|1t1z3xb:Driftgauntlet4|1se19hu:Drifthardy|15vaz3h:Driftjester|1t16bt6:Driftjester3|128tme9:Driftl352|ryflii:Driftnebula|1866b5g:Driftremus|1ipokyu:Driftsentinel|16z61s8:Drifttampa|1wnmhim:Driftvorschlag|177wdtb:Driftyosemite|vt80qm:Driftzr350|jh2u7r:Dubsta|1siho1i:Dubsta2|1ekheur:Dubsta3|bz19au:Dukes|1tmxnro:Dukes2|zallgj:Dukes3|zsoezm:Dump|17jor2n:Dune|8u30rz:Dune2|vdv8s8:Dune3|1lcn3nt:Dune4|1tv6h7t:Dune5|g1q3z2:Duster|1e7y99:Duster2|54qh1x:Dynasty|394zmp:Elegy|1pnwen6:Elegy2|1e2g791:Ellie|lw56c5:Emerus|1np477n:Emperor|13w0s7w:Emperor2|1ehtu8e:Emperor3|szxr3n:Enduro|zyi38c:Entity2|sx1tel:Entity3|1dnx0qh:Entityxf|ijlzuv:Envisage|xnmlu4:Esskey|1ed0rdm:Eudora|xpnphx:Euros|1ihza2q:Eurosx32|15zmey0:Everon|1wuwt2m:Everon2|962wh9:Everon3|1yy1l5q:Exemplar|1p8vsjs:F620|zz650f:Faction|15f2f2z:Faction2|11ap0rq:Faction3|qr022u:Fagaloa|14jzkdn:Faggio|x4azv:Faggio2|1dpkhag:Faggio3|in2c7d:Fbi|17ryydw:Fbi2|adm9in:Fcr|1mhz5la:Fcr2|1sjytns:Felon|1xjy8dq:Felon2|12159th:Feltzer2|194bcpc:Feltzer3|1ixsxfa:Firebolt|w2egzy:Firetruk|1l72ojj:Fixter|1e7gffc:Flashgt|mdyx5m:Flatbed|13w2qld:Flatbed2|nl4u3w:Fmj|onxcv8:Forklift|5miozu:Formula|12lq87b:Formula2|1g7usl7:Fq2|1rbrsv9:Fr36|1y4riwz:Freecrawler|h1h28r:Freight|1rptjpk:Freight2|31ricm:Freightcar|1gp33ix:Freightcar2|141dizf:Freightcar3|f80i3c:Freightcont1|3z0cjd:Freightcont2|amlj6q:Freightgrain|1m6cc4m:Freighttrailer|cbdmt9:Frogger|w8id34:Frogger2|vknj0b:Fugitive|fw1jmo:Furia|1h0q5eo:Furoregt|896xxv:Fusilade|xcs9bj:Futo|1a3qvgo:Futo2|c984ro:Gargoyle|159c5vp:Gauntlet|5rz1i1:Gauntlet2|bxztn1:Gauntlet3|vzoksw:Gauntlet4|zxcd65:Gauntlet5|m3q51n:Gauntlet6|vkojvc:Gb200|1662aeu:Gburrito|4wfytw:Gburrito2|18qc3l:Glendale|1jx6nrq:Glendale2|kevkvg:Gp1|gv4ihi:Graintrailer|15nw0ws:Granger|1upihfr:Granger2|oav5c:Greenwood|19hzvil:Gresley|lkn3kn:Growler|10muz3u:Gt500|1062ibw:Guardian|emk93j:Habanero|kxdq4q:Hakuchou|1usvzfj:Hakuchou2|1yhx4fa:Halftrack|7coyyi:Handler|q4v5mf:Hardy|p43fla:Hauler|6eusp0:Hauler2|127q4tx:Havok|1t1hwn3:Hellion|927mf:Hermes|4zgn4k:Hexer|m8i34:Hotknife|igdsyt:Hotring|1id98b7:Howard|1ybjahq:Hunter|81xtvl:Huntley|9xhqlu:Hustler|g1qq7z:Hydra|1b5bo8r:Ignus|ftom6f:Ignus2|1gapwcg:Imorgon|10cspcy:Impaler|gou1vw:Impaler2|1374w95:Impaler3|166h8sn:Impaler4|1r455m9:Impaler5|1w2veyi:Impaler6|7cxrnn:Imperator|r2zw5e:Imperator2|1mjadkn:Imperator3|1k6kkix:Inductor|12845fc:Inductor2|6x6ojr:Infernus|1bs1xgc:Infernus2|1dp8txu:Ingot|1wedex6:Innovation|1496i8q:Insurgent|y9jisw:Insurgent2|137crre:Insurgent3|eo22sh:Intruder|1fjuctl:Issi2|fegkpt:Issi3|adwam2:Issi4|pf9732:Issi5|ki0bdt:Issi6|uoaarb:Issi7|pn6cok:Issi8|115l5d7:Italigtb|1r1poxn:Italigtb2|1tjrjt0:Italigto|1g0lg8a:Italirsx|aylyf2:Iwagen|1opa87m:Jackal|hdzhp1:Jb700|6in598:Jb7002|1dkiffn:Jester|1gqf1uu:Jester2|1vh5vfu:Jester3|18v6zjl:Jester4|ok2zv3:Jester5|hhz3f8:Jet|e8uzxd:Jetmax|1x1hvga:Journey|184e4xt:Journey2|7mqspf:Jubilee|1vkqclh:Jugular|1j50e0:Kalahari|1x0t1if:Kamacho|6rjczi:Kanjo|1xyyopm:Kanjosj|8zw9k8:Khamelion|1bafq4q:Khanjali|1l8cybd:Komoda|m3xt9s:Kosatka|1o1p7bb:Krieger|1cbr5as:Kuruma|6smnbh:Kuruma2|15v2dez:L35|bfhpf7:L352|kzl6u4:Landstalker|1l64oiq:Landstalker2|1du13om:Lazer|1en43md:Le7b|aliyxz:Lectro|7rejy9:Lguard|1x4v6tp:Limo2|1yum1u5:Lm87|1jgpbf5:Locust|usgjws:Longfin|y7epbb:Lurcher|aa0hum:Luxor|1ey5iu6:Luxor2|7z366j:Lynx|17k88d2:Mamba|1658v81:Mammatus|zwf1jc:Manana|sekorh:Manana2|19u3ou0:Manchez|hyw78j:Manchez2|mwap7s:Manchez3|1hrv3b7:Marquis|keexek:Marshall|1wo0ape:Massacro|1okz8gz:Massacro2|17kebbe:Maverick|5qyoq0:Maverick2|xt9fou:Menacer|f4k83m:Mesa|1mnrmtg:Mesa2|10w1e8h:Mesa3|edav6g:Metrotrain|havu8p:Michelli|15v4y1j:Microlight|2qbu6r:Miljet|1gtjid2:Minimus|1eabdqq:Minitank|1tw9pk4:Minivan|1gekauo:Minivan2|1m1upq3:Mixer|7uxmdx:Mixer2|1mmzysv:Mogul|pwccuz:Molotok|1rv3b4r:Monroe|1l1g63f:Monster|sh1ibu:Monster3|dwcf0c:Monster4|1n6z43g:Monster5|da0005:Monstrociti|8ovhvj:Moonbeam|vd4ejf:Moonbeam2|thri0m:Mower|eyny8b:Mule|1hnoxrf:Mule2|112yr8x:Mule3|w684y6:Mule4|m8554s:Mule5|1kfm913:Nebula|1oj4e46:Nemesis|188j4iq:Neo|14g9p0u:Neon|h3q81v:Nero|i37rso:Nero2|18gtw13:Nightblade|12w4p98:Nightshade|76d5g1:Nightshark|1dm349c:Nimbus|h2wzmk:Ninef|1auzeo1:Ninef2|v459ey:Niobe|h55rh2:Nokota|14rwvgu:Novak|1m6ejp3:Omnis|1qobd1z:Omnisegt|oonv4j:Openwheel1|jjc7js:Openwheel2|emlk78:Oppressor|y7wzbn:Oppressor2|mb09va:Oracle|1qkinxu:Oracle2|wv3d92:Osiris|6rek1f:Outlaw|9ey6pp:Packer|yqk35w:Panthere|1rw3ds0:Panto|om0ja4:Paradise|1rmk1nf:Paragon|nfbsa6:Paragon2|1jduyx6:Paragon3|ecny02:Pariah|1lns08r:Patriot|1s2igvs:Patriot2|1ny5rus:Patriot3|1ugcgee:Patrolboat|11u6ir5:Pbus|5pure2:Pbus2|1jzsphi:Pcj|15yd2i2:Penetrator|1ssdnps:Penumbra|1ol8mai:Penumbra2|u9rzcs:Peyote|156t5wk:Peyote2|ibbj2b:Peyote3|14rp1c4:Pfister811|zol8zv:Phantom|17r0rrs:Phantom2|2xjiho:Phantom3|1ww51w1:Phantom4|10djil1:Phoenix|oxrw1f:Picador|hu7wqp:Pigalle|1vc2hz5:Pipistrello|wk6dnr:Pizzaboy|12srb94:Polcaracara|xs67w3:Polcoquette4|1m8esif:Poldominator10|183ucp3:Poldorado|v9xpa2:Polfaction2|1emk4x2:Polgauntlet|sqdecq:Polgreenwood|xugerp:Police|184fsap:Police2|vmheqy:Police3|12ec4hl:Police4|17c86l3:Police5|1yghy2r:Policeb|1393dpz:Policeb2|19m2f3r:Policeold1|15lvbq0:Policeold2|7jwz85:Policet|1b4vry5:Policet3|knvixc:Polimpaler5|o0hh2u:Polimpaler6|5uoy55:Polmav|1d6jmmo:Polterminus|1x1vd7s:Pony|flvvpd:Pony2|1u5o2gp:Postlude|yxgmf1:Pounder|rcjsyj:Pounder2|1c3q28n:Powersurge|1b1fkpu:Prairie|c9irfy:Pranger|1qyhvor:Predator|13vi74r:Premier|nfbwa9:Previon|1g02q1b:Primo|11aaml6:Primo2|5w6pl6:Proptrailer|z469vj:Prototipo|1c3t5ts:Pyro|hsqq60:R300|17q3xwb:Radi|19qn2pp:Raiden|3ytu8d:Raiju|6gqe0i:Raketrailer|108jv44:Rallytruck|r7jsts:Rancherxl|vz936z:Rancherxl2|131e13o:Rapidgt|sqmien:Rapidgt2|xwgfdw:Rapidgt3|t4msu1:Rapidgt4|1nva0qh:Raptor|uzhr8x:Ratbike|1q5xga3:Ratel|1nzwoni:Ratloader|1pabx13:Ratloader2|1uat2wc:Rcbandito|3vcrmt:Reaper|1f21b9i:Rebel|1177vij:Rebel2|1dhwhw:Rebla|wz35z8:Reever|1yshde0:Regina|mryk4e:Remus|1guwwv7:Rentalbus|ug5te2:Retinue|xljymi:Retinue2|1s8vxll:Revolter|dx6vf3:Rhapsody|14ce51q:Rhinehart|cxz8gg:Rhino|19ol103:Riata|1f39xnu:Riot|1714v5g:Riot2|1l1frp5:Ripley|zc6goh:Rocoto|1iwf0pz:Rogue|adct18:Romero|f5osm8:Rrocket|1rjn6hl:Rt3000|16ttgi4:Rubble|1k93k6g:Ruffian|1v9ircp:Ruiner|fkjhrx:Ruiner2|cv14qf:Ruiner3|s89rlo:Ruiner4|j7v3nx:Rumpo|15nd0jb:Rumpo2|oemxtb:Rumpo3|bwgtd4:Ruston|1tnuco3:S80|iqu7wz:S95|175w710:Sabregt|3ox72b:Sabregt2|1p457pt:Sadler|c54tzl:Sadler2|d16jpi:Sanchez|1azv77i:Sanchez2|onv93b:Sanctus|1fd7bo0:Sandking|gd1vlx:Sandking2|1xnx3br:Savage|ey3gm5:Savestra|md0yvd:Sc1|1g28irb:Scarab|pi5hb4:Scarab2|1pfy1nv:Scarab3|1e9ncpf:Schafter2|1ago4o6:Schafter3|on361o:Schafter4|1kc9xax:Schafter5|vsgm3o:Schafter6|1qmynqo:Schlagen|1mofrli:Schwarzer|1vy1wr9:Scorcher|1ogxg71:Scramjet|16whz33:Scrap|1sjbnof:Seabreeze|1hzpoo4:Seashark|1ou5xwk:Seashark2|1tvxrnt:Seashark3|1n0evo9:Seasparrow|kbyjnb:Seasparrow2|qcziwb:Seasparrow3|k799eb:Seminole|15306qu:Seminole2|mblapu:Sentinel|eg54j1:Sentinel2|i9fl4a:Sentinel3|1cl9e0p:Sentinel4|18t1k37:Sentinel5|m41fro:Serrano|15yjih7:Seven70|1ey0z5h:Shamal|djq8yg:Sheava|176wh30:Sheriff|vsgnpk:Sheriff2|mdm2l8:Shinobi|1sbm2jy:Shotaro|ha50df:Skylift|1hqejo4:Slamtruck|c2hsrn:Slamvan|ds854s:Slamvan2|iilsm1:Slamvan3|10y0mb9:Slamvan4|668ahs:Slamvan5|st5lci:Slamvan6|ctpygg:Sm722|canbxw:Sovereign|v719vk:Specter|hrvj2f:Specter2|3tkx0r:Speeder|78hyy2:Speeder2|1lmo4jw:Speedo|c1sqiy:Speedo2|3mr2xp:Speedo4|1yafuhk:Speedo5|1xc6net:Squaddie|6mgf5u:Squalo|5b84tc:Stafford|vt55b2:Stalion|1sdzfu6:Stalion2|1aled71:Stanier|16wgezi:Starling|pkcrrv:Stinger|10bgbne:Stingergt|nxx0sh:Stingertt|swdoxe:Stockade|1vhfj1y:Stockade3|i0ujlc:Stockade4|shwt39:Stratum|369fua:Streamer216|st2555:Streiter|12l7khv:Stretch|rzj9up:Strikeforce|enzf4x:Stromberg|4zdzyy:Stryder|zxa06o:Stunt|crggfj:Submersible|1he8t7y:Submersible2|gbwwgo:Sugoi|g1vadw:Sultan|efl2xo:Sultan2|1u7ugkj:Sultan3|1u52ev0:Sultanrs|1ucnjd5:Suntrap|ikqfiu:Superd|bqu0l9:Supervolito|17dx64k:Supervolito2|6cnzr5:Surano|bkfrtj:Surfer|1dcfm6e:Surfer2|1hwlx45:Surfer3|13oxw9g:Surge|bde8hk:Suzume|1texiia:Swift|hsa8uk:Swift2|89z2m7:Swinger|ri8joa:T20|w9okr1:Taco|1re501j:Tahoma|1icgn9q:Tailgater|1eg6xes:Tailgater2|1g9jcse:Taipan|g33pug:Tampa|1hb8nlx:Tampa2|1f0fv8x:Tampa3|1a31d9o:Tampa4|1mxy88n:Tanker|wcoio2:Tanker2|9owb3k:Tankercar|1j7wm73:Taxi|10cpy4m:Technical|jj29q3:Technical2|mfegf3:Technical3|4ihtnz:Tempesta|1k8uvdt:Tenf|4jp24u:Tenf2|12594kl:Terbyte|2rql1p:Terminus|h25yj4:Tezeract|h9ook9:Thrax|ud4g1v:Thrust|on16pc:Thruster|1ckh64o:Tigon|ss2nt:Tiptruck|1jcu8gu:Tiptruck2|wrugnn:Titan|e71j0e:Titan2|o2ux9r:Toreador|ovmicw:Torero|1wan2ka:Torero2|7onv0c:Tornado|pbko1w:Tornado2|t57rrn:Tornado3|11el1i5:Tornado4|15auynj:Tornado5|199a54j:Tornado6|hpmjov:Toro|f14tpp:Toro2|1fp5cq4:Toros|w3n07f:Tourbus|1d5deqo:Towtruck|1rprr2e:Towtruck2|1nxa35e:Towtruck3|1k42fp5:Towtruck4|ydczba:Tr2|tiarl9:Tr3|yla500:Tr4|r5a8i4:Tractor|10otwwu:Tractor2|nwowql:Tractor3|ourprt:Trailerlarge|xcagrx:Trailerlogs|1kionbi:Trailers|18wp6dt:Trailers2|10zb5gt:Trailers3|1gtvh62:Trailers4|1cym2tk:Trailers5|bs04h7:Trailersmall|13wpk8r:Trailersmall2|vpcbh5:Trash|1e9i34s:Trash2|1cnvycy:Trflat|inhzl5:Tribike|1emja3w:Tribike2|1sescaw:Tribike3|1oo6uu:Trophytruck|1o27942:Trophytruck2|4so01b:Tropic|nyi6ll:Tropic2|v7o23o:Tropos|10ag183:Tug|h93vka:Tula|o3b3ht:Tulip|4g0fc4:Tulip2|1isdkwh:Turismo2|1wzvvqz:Turismo3|6r0z4x:Turismor|15qx0vy:Tvtrailer|7sfwmw:Tvtrailer2|1sszrgi:Tyrant|y74kcb:Tyrus|pdhxo7:Uranus|8jsw8k:Utillitruck|eof0bv:Utillitruck2|z9v8wv:Utillitruck3|5lkkhv:Vacca|1wp816f:Vader|w2lljg:Vagner|c8qys9:Vagrant|18kd3b1:Valkyrie|piqq17:Valkyrie2|1y7vc3h:Vamos|19k0i3p:Vectre|17cu7vu:Velum|htguso:Velum2|i8fd0k:Verlierer2|4xras1:Verus|m6rkfr:Vestra|xb9q6q:Vetir|1kunxtm:Veto|1ac9ns9:Veto2|1ldfhyv:Vigero|15y7vng:Vigero2|65ukg7:Vigero3|1ehan1v:Vigilante|1cnitxd:Vindicator|1qsl0ea:Virgo|1k5kfwa:Virgo2|9ws6o:Virgo3|b2fdr5:Virtue|1sjyt1w:Viseris|1iitn28:Visione|1cbs7je:Vivanite|7egiy5:Volatol|14icuep:Volatus|1875g3i:Voltic|gd00ga:Voltic2|x6pu7h:Voodoo|8nt8f7:Voodoo2|1eiqv0t:Vorschlaghammer|1oy5o8s:Vortex|o32cfx:Vstr|mpisrs:Warrener|9l9jpm:Warrener2|te72on:Washington|13eqvlu:Wastelander|r6ttnu:Weevil|1il385k:Weevil2|q5k5vs:Windsor|1340esh:Windsor2|1vjwesm:Winky|1ossx9v:Wolfsbane|wix69t:Woodlander|f6fu7d:Xa21|jwizam:Xls|1rvwm5k:Xls2|uyjczd:Yosemite|13nzqfc:Yosemite1500|s0ez53:Yosemite2|14c77r:Yosemite3|12xsxk:Youga|gyxy5n:Youga2|ttb0se:Youga3|ol1b7w:Youga4|11h5lh5:Youga5|dvibex:Z190|aud6z7:Zeno|1btq51x:Zentorno|l8o7yp:Zhaba|1ggxi2r:Zion|1farp5k:Zion2|usvzon:Zion3|1ic7x2j:Zombiea|1plq9hj:Zombieb|1nr03nh:Zorrusso|14aina0:Zr350|8xk8xu:Zr380|1gqk1qe:Zr3802|1akqafw:Zr3803|cjtrlt:Ztype";
  const WIG_COUNTRIES = "FJ|Fiji|wwDhKAJLDNDBIKEGAMG;qvD9KGEGFBLNBJCBKIGIB;rwD_JBJBBAKEC~TZ|Tanzania|mVREDoCnBCLcTJXCLMFCFFLCFBJGLKTGDPLVHLAFFNAFBXGNBFaHKDGRELGLCHEJGJYLMDMCKDSKAGIIKGEBIDEAIGCAMHMICWAoBC~EH|W. Sahara|tFqRABADAdhCACxBTBDJEdtCAFFCIsBCEIIIGccWKYGCGQQCIBKAGEMAAMCA~CA|Canada|3sC0eDAlBUNIjBILSEMZKDQXOAKKKAMhBOTWNORKLILKTFTLPONITGTAAyDAqCmBDgBJUBSIYGeBeIgBGOHOEGKOBgBRcOCPYEIGYBgBHuBHcDUCaJbJkBD2BCSEULWKTIMIaAQCQDULWCiBJgBEeADMSEgBHARMQQAKUVMXICWYOaBUJcVRJmBDBTcQYNFNUNUOOSCWcBeBaJCJPLOJBJlBNbBVGFJRRFHXNbBPHBLVDZPTVHPBXeBITKNcEmBHUHOJYFWHgBBWBBPGTOVeTQGKWJeNMgBIWOMOBONSXOYWJSFeOGiBFUBSESFYLGHkBAARGXSDQLcMUWMIQRaXWXHNaJSLgBFOFIPODIFCXNFNHhBFXRhBBrBEdATBPNZHdbVRQEiBaoBQeCSJRLGVGPaJiBEUWCNMHXLtBLRHXPNCBSkBQfAVDNMAcHGNDFEPNFPHHHDFABFjBAfAHDVNBBFHRATAJBEDCFABZJVDVJFAFCBEACEGKMGMDQFSTKCEBCFADEAEDBFACCFCBGPGPIRGTIRFFAXGPDTITCNCFCDMHAAHnBAjCAjCA7BA7BA7BA7BATA7BA3BA;v0BinBQIaAADXJNADG;7xBwtBVKCIICuBBkBLAFTCVAVDFC;lyB6mBIGIAEDHLHCFGCC;v6B8uBLHbCXEKKcESFIF;z6BuwBJAlBCDEoBAODBB;v8BoxBYHDFdDPEJIAIaBKA;h3BwuBhBCzBGHMBKTIpBCVIIIoBBWFoBASFFHYFMDcAcBgBEoBCiBBUHGHNDbFZE5BDnBA;xlC8wBcDFFlBFbGQIcC;rlCoxBaDXDfAAEUGKB;3iBigBJLNROIMFFFSFIGUHFNOECJINJPHBNEEQDEXRLAOKTETAnBABGMIHEQMUgBOMQGKADF;t0B2oBWFYFAJQCOHRFdGLITJbJHKZBQKEQGSOAEJKEMF;nxBotBUIsBLcHCJmBGUNwBHSHSRjBJwBLeFeReAFNhBXXIfUZBBLULcJIDMTFNZExBQcPWLCH1BIpBMXKGGdKbKAF5BDRIOOmBAoBEFGIKYUDIHIdKpBGOEVORAPIJFjBDnCGrBGfCPIUIbAFUQSUI0BGPLQNUQyBKiBVBLmBG;h7BquBqBAmBDdRXDVPVCLQAKKKUE;5sCyvBiBQqBMeAcCBNPHRAlBHfDbE;9yC4hBUCFVQPHALIFKLGBKAGKD;9hCyxBoBB2BHOJIHfCfGtBCUGXEBI;ltCqeJBhBIFIPGDGVEFKAGWDMDSBIFKJUHIL;9rCwuBcDyBAUFWHZFvBNZNAHzBJJItBMIIOOSOTMkCC;rjCsvBSEUAEJLJjCBxBJdADGqBK5CDbEcUSG4BHkBLiBAbSSIWBGJIH;xiC2tBWHMTGNiBJkBJBHfBMHFFjBCjBGVBlBFxBDjBBLKZGRBXQMCgBCcAaElBErBBbAJIuBIfAhBGQOOI2BMUDJHuBGcJWKSHQRKINUSCUB;3-ButBVOWIYDkBEGFTJgBHDRhBHRCNGxBQAGqBB;ziCguBaAQDRLdOGC;x9B-vBQHALJNfBVEAKfABOWAeGcACC;_7BsyBOGUCHEuBCaLiBDgBDQLYHbFjBNjBBpBCVKCGQGlBAVGLKOI;n5BmzBeEYAmBEeIYBWFQMaCkBC-BCKB6BCqBAsBB2BBqBBmBFBDvBJxBDRDsBAtBLhBFhBPnBDND7BBcBNDQJRFfFJHbFEDiBAAD1BLzBG5BDdClBCBKkBEJOOC0BJZOhBEQIkBEGGbIHM2BBQBgBItBClCBjBIPIXGDG;_uBkqBNFVADKIKSEQFAHBD;l8BurBOHNFZGPBbISGOIUDMDGD;poBmfGCaFWHADJAZGRK;_nBsdGHQDSAJHHAXIFGIG~US|United States of America|3sC0e4BA8BAUA8BA8BA8BA8BAkCAkCAoBAAIIAELGBOBUBUHQEYFGASGUHSFQHQFCFGBBBGAECADEDGACBBDUJGREPFLJLDFABCDGBGAWKWEaKACBGDEKCUASAGICCWOIEgBAkBACGGAIEIIGQQOGDOEIFAbOLCFTJVFTFJLDDALGJIABGGDBFLBJAPDHALBPFeEGDbFNAAEFFGBDNNPBGDAFGEJEDAHFHJPBCGMJIBSDJELNCOFARGBCFETNPTFNLJAJHBFVNLJHLDNENGPKNAJIVANAHFLFBJCBIHGJQJQDIGOFKPQHETJDCJKLEVBRCPBHBEFAHEDDBHCHDNANMRBNELBRDRPTHJJFHANCJEFHBNGPGFIDOLMHMJONIPALPPGLGDKFKLKJGHIhBAAJPAnBAtBOdKCEZBVBDKLMJCBGLCFETCDEBMTUPcAEJGNSDQJKEQASFQISCSCSDcFQFKCEeHKRGGDQFQ;jhDyMEBCBGHHFFBDDDEAEDICCEEBEACCBIB;vhDgNBDFADEBCCCGBGB;_hDoNABJACCIA;3iDyNCAEHBAFADEACGC;zjD8NCDDBFECACCEA;hoD4lBQBCHLBLCNGUE;3_CokBMBKFRJTHJGDKSGME;j4CyrBApCAxDUAUFOHQNUMUGMJMHSJONUViBNALJJLIRGDSZQLSRCfAXGpBUREjBIbBlBKXIVDENLBVDRFVDDKKUWGFGZLNLbNOJRPVHTFFHdJFJXHNARDTHRFhBFBEWISGWMYCKIcMEEQIEOKMXFFELHLKFFHKTHLABMEGLIZDRKLEBMNIIMQKGKQCOBQIQAOGDIJEOILAVDFFNGdDbGHIZMcIsBKQABJqBAPMXINKTIbIMKkBAYKGKUIUCmBKSBeMeFQHIEiBBBDgBDUCqBFmBBQBaEeFWD;prD8nBMDMCQFUBBBNDPEHERBDCCI~KZ|Kazakhstan|02B4ePNPABTJJnBGNjBLDlBHShBNFCJNCJIbChBAHBbILDBLhBGLBDHLDZNJNFAFIZCDQJACUXOhBAXDRSRIdODCzBLCpCJANONGXDHFBEGIDIXGHSLGAGUBAOSEQBESDOTBPEXHRDJECKLMPAPOKQDEOWWLCOqBWeAsBNYHWIgBCYLGGcAGKfOSIDGUGNOIGsCIKEyBISIkBDGVUGaHBJUAyBUHFaPsBxBMKaLeGKDKLODIHaCML~UZ|Uzbekistan|gjB6ZBqC0BMEBeNSHSRYEiBAYNBTKAEPaBGHGAKOaOMEGBRNQHOGYJZPPCHABGEKbFFLJLPCFJQDENLVNGLAAMZITKNKVOJUHETBHEBQbMPLRHEJVA~PG|Papua New Guinea|k4CzBiBNmBLOJKJELgBLGJRBENSLMVMAAHODFDWHBFNBDGRCTEPMJMLQZKPFLFCPPFJCVCAgCAiC;s_CpCIFCJFFDMDIHGLKNGEEMFGDIDIJ;y-CzDJFLDJAPGLGCGSDKCEKCACJMAGIKGBMMCEDALFLJBDD;4gDpDGFILKFBFFBHIJMDQECCF~ID|Indonesia|k4CzBAhCA_BRQTEDFZAIQOGFWJQlBSPAdUFJHBDIAIPKWGOABGdAHMREHKcEKGgBHCHGfWLQWWMSASHOFWD;kuCxFCDAFNNPFBECGIMUI;8zCpEBQEGEIEFAJJN;2pCyCLRORBJWRXBFNARRNBTHdBGVHHMNCJGXHHKNAPCBaJGJQBSCSMOCNOJOEMBMKKCSFQEKcIIIWWASD;8wC3BWFGPPKPALANAEMaA;qvCrCNEDIUCEHFF;-vCsBCLMBCHBPJCBNIJFBHMFaEQGI;6sCSYAUOCDPTNDTEfARDDNSRMIkBIAJJEHLRHUZDFSXALLFHGKQTHDGCINMCUNFCXAbLDHGGSDUHAFOIOCOKgBEISOQFYB;mrCtGZOSEKFIFBDHB;6rCpFOASIBJdFbCAIQEMF;-pCnFMCEHVDNBLAIKKCGGIF;6jC_DCHmBBGIkBHINeDYLVHVKRBVCREXINCHDjBIDKRAOUYBQFIB;ohCVCNIJOBKNDXBfVAPSZQHMPQJQPcPQFQHQROJQPMTWBKMBgBDSRONMHSVWAQNMPOJHPMHIA~AR|Argentina|7qB7gBIJKNaLcFJJRALGLATAAuB;_jB7SFPDTATDFBLBJaRDNOHBJRZdJnBDVCELDPEJLFVDRIHFCTOFKIGLRFPLBTFJRAPLFNUNUDHRXLLXRHHHGVOJJAREvBCHMAONAFGBWQIGOBKKQGaBMKEBIJEGIHIDWIEDaEUGSMGFUASOOAQMUASFEHiBMWBSGSOUOMFIEGAiBWKGUBGQSaFMNIQYACDmBhBQBYPUHEHTdUFWBQCSQESKEKLAPRLNHVTZZ~CL|Chile|7qB7gBAtBUAMAFHPFJALCPGTCZMTKbYSDcNaHKKGOUIOB;vrB_KKNCNMHHTMVIbOECFFTVJAhBDFGHNLNTFRCRLVIhBGDARLTAPNNARGTLFFRDTEZHDEVIHFHKDCHJDCLFZJPCJFNPHCVGFOAANILwBBSDRAHDRHDRHBXIVOXKHOGMJMBiBIUWQdGSQGiBYHKqBNGFZLEGcGmBKMFUBWICMgBOgBKeFeGQBYMaEmBGqBGsBBgBDeKEGK~CD|Dem. Rep. Congo|qS5CERBJELMLKXHCZDFBDNEHDXBTEDOHGECVPCHKFIPEDKLFPCHKLCJBAGHCHANBHADBAYFIBMCMDIAMXACIJABDLBDJDFJEHDLBHMDGFMFO5BAHBFAHBBGECCKCEIEGBGIKACFIDMOMIEIAQIUKKMKCGCGCIAMCQEOGKCMAOIKMGQFMHQBODGMCCKBWKIDGAEGICOBMBICMPIBGEKBKEGHQNAXIBFHHDHJDJBPDHANFFALDBBJGJAX~SO|Somalia|gahBLQAqCSWEGOCSOaA4B8BOQIOAKAUAIIAIEMCIGIAAFBJALDFDVJVLZRdRVVZTRdRTPVXDJDF~KE|Kenya|wY9CbUBMnCoBDEAUGIKOGOHYBKJOMKOOKDAJIHOAYPGAGAEBOBGISKIHOARVApCMPNHFHFBDNFHDLHH~SD|Sudan|sPkFPKFGBGEIAILMBIAGHGAMDGHACIGIBIGGDEGMIQSBBwCCIWAAoBwCAuCAwCAGTDDCTIXIDKHJLNBFFBNJdCHBPHTLJJPBHHFFTARAQDAAKBGJIBOCQJAADLAEFCLJLJNLBPMHDBFJDADTADENAFBFCJKDGNBFJFRFDFBOH~TD|Chad|8OoMCvCRCHPFLEDFFCHFHBHIAEFALIFAFNBJHNVRJTCFBCHJFHHZHDEDCDFPBCGFOBIJEJKEKIBGCMALSCOBMHOCILCAMJIKaYSCaIqBEIHGAGHGDgBUKuClBwClB~HT|Haiti|5sBqMCJBHDDEFAFNEHBNCHDLGCIUDOBIGJIAILCEGMASD~DO|Dominican Rep.|5sBoLAGDGEECIBKCEQAMFEAEFMABFKAKHHHJEHAHABDHADEFBHNFEAE~RU|Russia|2vDusBaIANVADG;2egdJLRDTTSRBNWXLHDDHANMFCLEFITELBBCbKdEPEBDZSXIPKOEQQJIcIAGRDCIKGSCEGDMIKAGdGLALKPDXIAEHIPCBGGELKVBFCDDHAFMDIECQBIGFENECEHELMEGBKTEJBDETGFMBIJGIGFSOMBEWKTKqBaSMIKdOIMROOSVWSQfOEOQCiBIUGiBL2BDsCXQHANVJfF5CQNDgBNCJATaFQDCILKOGwBLQGLOuBUSBUFKOPMKMNM4BFKLXBALOFgBEEMqBKmCSQBTLYBOGmBCeIWLYMVMMI6BHcFoCVOKTKBGXCIILQAGkBSOSOE2BDELTPOFGNDbWLJNlBbWBIGWGGKSKLKIOVCDKQUZQkBODOKCKLHTWBJOiBIqBAkBJRQBUkBGwBBqBCPMYMWAoBK0BEGE2BCQDsBKmBAEKUIwBIiBFbFuBBEJUE6BAsBJQHDJVFzBJPFYDeDSEKNKGgBEgCDEJ0CBCOqBBgBAgBLKLLHYPgBHUUgBHiBGmBHOGiBBPScI0FLSL0BPwCEoBBQHBPYFcEkBCkBDmBCkBRYGPOKI-BFqBC6BJcHAvCZJZCSJMPKFCHFFjBE3BNRBdNdNHHbOzBPJIRJbEFNXTCHWDBbTBHPIHhBLHVdDFVbRHOHeLsBKcSMAIgBGkBYiBUkBQQeXBLRzBVPazBHxBfQNrBDdBAOdEZJ7BChCF_BlBtCvBgBBKLUDMKWBcVCRPTBXHfdbHNZXbVLLbLLALKbNBHDEAKKAEYFSSGYDOUGWIIKSfFRHdAHSXOhBIHSHOFINUPIdGbBXBPJKFAJJHRTAJbLXIXBJGLCdNZBRFZERALKTKTCZBRDbIDQXERCVIVTILRNdGTANKTARGdJlBPTDHBLMZBHINEJMJEdFZMLJrByBZQIGxBTTACKZITFFWjBERHxBHJDrCHHFONTFEFRHgBNFJbAFFXMfBVHXIrBOdApBVBNVMNVEDJPQNQAMLBJKD;06B0yBqBGoBLuBRFRpBB3BEhBIPOZE0BO;ogCyxB0BLFHxDHmBaQCOA;42CyvB2BAoCJPPpCAfDnBOKMaE;08CivByBDVHfClBIGGkBD;u3C8tBSIaCcHCFdApBCBC;gcsyBoBEeAEFMGSCeDHDZBRBBBXDVEMItBA;mO-hBjBAXCEKcGUDKBBFAF;uhBkuBwBQFKuBKiCOiCCiBIoBCOHNFnCJ7BH9BTdTfRERmBPLB_BEFIjBGBKUEBMoBQRE;q5CyhBITBRIVWhBdGLbSVANPMLNDQCUBWEOCcLSCcSKHIKEEN;ptDgqBBLOFFQ2BDoBRTJfBBRHDRAPGZGDKTCXBJGEIXDKJLHAwCyBP0BT;1vDqsBZBAOCCSAcFBDTD;8U4cGEODGAEDCBKFUCDHVDZJLEEITGCEUIDC~BS|Bahamas|rxB4QKCOBADVDBI;zwB8QQHDNDCCKJIAC;7wB4PGAIRAJFBDMHGEM~FK|Falkland Is.|nmBrgBYMSFMIQHFHbFHIRJJK~NO|Norway|uJ6xBIGeCaHgCNxBHJPRDJPXApBMSGdGnBSPQ4BGKFcA;uTwrBhBHPBIOZIdHJNTHTEZBXMLFLABNlBEFLRANNTVdbGHFHTCNTCZMJFXPNJJLMnBXbDZKHWFuBSM2BSmBUmBcwBmBgBQ4BYsBKgBBeQmBAkBE-BNZFWL;kRiyBdL5BB5BEDEbCVI-BGcDUGyBFoBF;uP2wBrBJjBGOELIqBEIHcD~GL|Greenland|nd0zBkCMmCAaGmCCgFB-DPlBHrCArDBKDmCC-BFmBGQHVJ0BGgDI8BDMHxCNJD_BDuBBXNPLAXYLdBhBFmBJERVAaRrBBYHHFbDbAaNAHnBIJFcDaLGPhBDPIXKGLXL2BAcB1BP1BP7BHVATHbTrBNLBbDbDRNANJLfPIPJPJTbBdSnBARKNUhBYJODSbSIONIUYeGIIEQVFLDRBXGAOGKUAoBDhBMRGTBPGWSLIPOXUZIAI1BMpBC1BBvBAXGhBM0BGoBCzCEtBICIsCKqCKII1BGQImCOeCJKwBE-BE-BAWF0BKwBFcBqBFvBKCI~TF|Fr. S. Antarctic Lands|irBreOFSDCDFHfBAMEIAE~TL|Timor-Leste|kuCxFCEQGOAICGBFFVHPFAGBE~ZA|South Africa|mK7RKKIFEHIBOBKASKAqCGBMTBLEFOCKIKGEKKEIBKFQAOECGCKMCGIGMSQcOIAKDICKBKbENBVAFJCFAAFFHAFMLMCEKOADPBPFJNJDBHJFJJNXVNLNHVHJBBDLCJDVELBHAVHPBLHJAHGFCJIABDECMHOGEAOLUJQPa;kSjSJIHFLFJNONICEGKCEIGIFG~LS|Lesotho|kSjSGFFHDHJBDFHBNOKOMGIGKH~MX|Mexico|lpCqUWCaCBDeJuBNoBAQAAKiBAIHKFMJGJEJMFQFMQQAOHKNILMLENGHQFOFICHRDNBbBJEJGJEPONELIJWDIJSGOCQEMEMIGMAQEGOGWEQAMAGDAHLLDNEBDJDNFEDADAFLDCDACDTARAAJJAIHIDCDEBBFXAJPCDBFAFXWJGPGJBRFJBNENERKPCVKRIDGLCTGHIVMJMDKGCBGEGAGFKBIFKRUTOJORIBECMJGLKDOLALMHKBGJOHQCIPIFBLGBHCJCNIHONEFCAEHCAELGFGFMJGTGHGJAJKAIJIHADJHBAFMLMPKJECQDKJGNKBDDGNELMCCIBIIAKNOLGHMHMHQHS~UY|Uruguay|_jB7SMCUPIAULQJMNJJGLHLVLPEJBRKNBLMCMEGAUEUGQ~BR|Brazil|rhBjVFMKKLOPKTMHATQLBaaWUOISMAQJMJDEKCMAMHEFDHABIBSDGNGHDTEAcFKGEAMEIEQDMLGBIEMnBAFYEAAKDEAMLGLAHGNEHIVCVSCOBICOZBLHPHFFJANALBHCAePLRAHMLAEKLMHSGEAIMGBKEICIYOQECCSAK2BAKDMHGAOKEEBCILCAMmBAIGEFELEEMLQCCGQEIECIOGAERCBMAOHGEAOBQDGEOEWGIIBGKAEDBHGDGHFHDPGJCJMJKACEGAIEIEKAGAKBCEDECGIBKCMDIDGGEBEDKAGIIOKUIAEJMjBKDCNPPGFkBBATQMYFiBNKJDLYGmBJeAePaVOFSAIHGXELHhBJLbbNXNPFBFNClBFdBNFHDZTZBTRJDLVAdHPHVFVPRTBNCLDTDJNJVjBRPNHHTNL~BO|Bolivia|trB7GOAKAGGQIMIaCBNCHBNWRWBIHODIFMAMFALEDAJDAGXoBADLCHMFELDPDHALFDAGRKRCjBFJRALHVBEXAHPLOZGPRNDHcLWIULIBOJOMWHQEIBGIKASAOEGPgB~PE|Peru|1rB1CRABBPDXNBHDHCJLFAHFDIRMLDJMAILSAQMAdIBMCQfDFANARHJCFDHIPLVFJJDTKBIlBUjBWPOHQCGPaTkBRoBHKHONONIGIJUGOQMCHFFCFICIDIJMKCMOSYIWUGODOGCOHGJIFMTQBKEIBMAQHNTGBKJ~CO|Colombia|5pBaDDDMDGHFlBAALMBBHDCJDANIFELAJJ1BJKFCOUPILAHCJDPCLUHGFKNIFBHGJGFBPCFIDATMBGICBKGGKCIMIMHEEMDSEEDSHKCKIBEGFMCEMBOOICAIEQMKMACEQBQKIGIIIAGFDFNDDJHFFFBPFJKBCJGDAHBHCDEBEFaCMBORICOAMCIDDJDHBNENGFADJJIDEFGT~PA|Panama|rwBuFBDGLDFHCBJFGDMEEDCDGJGJBDFHFDABDKLFBBBJBDMBDFCDIHCFCHABDBCCECEBEECDEAIICGHADIACAGDKCIEMEGGMABBMBIDIFGD~CR|Costa Rica|xzBgGHBAHEDDBCDBDBDJEDGCCAGFEHEFCBGFECFDDDEHCBEAGCIDCEECCODECGBEDGBEEGJIHKH~NI|Nicaragua|p0B6GDDFCDEFCDBNEBBHGHIDGJIJICEEDCCGACGEABKGAEAEEGDCEECGGCEEECAEBEBECEAIECCIABBBDCHDFBHBJCDAJBBBHAFDDCFCD~HN|Honduras|9zBsJHABBHDDADBDCDCBADDBDFFDBBDFEDDDAFACJDABFFADGFCCIDCDCHDAEFCFEFCGGBEAEKEKICAEEGACBCAKAKAGCCCGAGBEAECKBCBGDGDIBGF~SV|El Salvador|73BgJGBGDGBADIEEBEBBHBFLCFCJEJAFEAEIEECBEEA~GT|Guatemala|z5BiJAGCGBEKQYACGDCBEHEHIKAAKSAUABPAVGAGDCEGDJHJDADCDFFDACDDBHDADJELAJEJI~BZ|Belize|13BkLBEEAEBGMEAABEBADDJCBBHCBDJDDBBDFFAAWCQ~VE|Venezuela|9lBoDCFHHVFNDFDPENCDAIFANCLSBADNFBHHDPDBFPBLMFUDGHEKKAEFGDOCOEIEKHELBNAHBNSLCZBDGDCBECIAIFEBKJCGKCQGGIGEKOEBFJBGHALJJIPIAGQFGBQYIBIIIGNOBOJAFSBWCKHQBMGAEYCYAPFGJQAQJCPMAGDPLAHGHDBNDCJFDOP~GY|Guyana|pjBmBFAJAHDHDFABDJALKBKFKEQGIFIFECIDEJANQGEBKOEECFIAIQMOHMNAJIAMJIFDRLFADBJIPGAEJMR~SR|Suriname|hiBuBLEJBHCBFEDBDJCLSDKFAHQCKAEMGESYDCEQAUDJRCNILDHBJDH~FR|France|pgB0CJTHNFHJADEDCFFHEEICKEIHMBOKSIDODWPCH;8D-eKFcDJNBNFBJACDPLAHKCGHAFGHFFENMDDHRLlBGdFBLXDVKHDjBIHIKMEoBTWPKdIBOaEiBFFYSJuBQGQSEEFIAKHOJKCSJEBGC;uF0aOIEPHPHEFOEG~EC|Ecuador|jvBDENFNVTXHNRBLLJHKHEHBBGGGBIKODKHJLKEEBSGEEMIOBIMEMIULEAGHQBGCKFIF~PR|Puerto Rico|tpByLKBEDDDPALBAKCCQA~JM|Jamaica|vwByLOBKDEFNAFDLEJGCGIAEA~CU|Cuba|tzBwOSBQASFIHUCGDSLMJGAMDBFQAOHBDNDLANCdBOKHGLAHGDMLAREFEZEHEIETCNJHADFHBJCMGEIIEKEQCEC~ZW|Zimbabwe|wT9NJCHBJEHALKPCFMAIHCVWFMFEFQWBGDGCMMSQGCCIMIQCAHSAIDGDIBKFCZDNBNEFBLDBFNTX~BW|Botswana|sS5NbNRPFLFHLBBJBFNDPAJGHCJDDJJFJHNBDGCMLUFCA8BUAAmCQCeGIHMIGAMEEAGPGDGLWVIBAHGLQBMJ~NA|Namibia|uMvPApCRJJANCHCDIHGJJNQHODUFOFeAYBMHIJQLYDOPSBQKEMEOBMHCAyCCOJwBBkBIQEOBIDABLDFALHHIdFPBAlCTAA7B~SN|Senegal|tKwIHQJGIEKOEKIIKBKEKAKFOFMNMNCLELGFCFAHDAJCBBDBNGJAjBAFBFALBBQSBEEEAIEIDIAKEDGHDFAHGFADFVA~ML|Mali|lH4HAIBGFGDMBMIECMIAMFMEIAEEwCAEODCJ2CJ4CgBAkCrBiCrBGJMDIDCLWCAtBLNBLPDbBHFLBNADELBRHDHPHBFHDJEFFBNPPAFFHCLHDDBDIFBDADFNAFEBBFGAGBCDBAGEGHIBGDEDAFBFBFFHCFGBAFBDAAG~MR|Mauritania|1KkNGGuCADeEKUCByBiCAAesCvBfAK3CK1CEBDNvCADDHALDLGHABLHDLOLONGJGJAJDJCHHAMEKESDUBKCKDKLI~BJ|Benin|2B-DPDFOCuBDEBKFIFGCKGCEIKCGGGGGAQJAHELDHCDJNFFDLALAf~NE|Niger|qJqOEfIFAFIFDHHpBBZXRJZKHALMBBHFBAFDANWDAPLPGJCFDLCLHJBXKJDJAHITITDFDBJFHBRPKFAFFAOXGAILOBICKMCIGcCQECMMOAuBcI6BoBkCmBgBJKJQI~NG|Nigeria|2B-DAgBAMEMGGKOBEEIDMAICSGICKGEUEUHIHKAKEYJKCMIMBGEKBQFQMEAOVEAIHBDBFPPFLBLDDDNLHBJFHBHLHLKHBLJFBHRFNTHHCHFPCJMHONONARA~CM|Cameroon|iJiIINCLBNMRLAFBHCDJKJKDCHGNBFJTFDANCJBFKJAFILKFAHCFBLPGPEXCBALBLCJAhBAEQHMJEDKDCAGGOISGCMKICMJMICIGICKMIEOEECMGMQQCGCEHIAGGC~TG|Togo|S8GBJGFGHCJEDBtBGNPDFIDMBKESDIBQAOHKAGSA~GH|Ghana|A8GAFIJANCPEHDRCJELGHfLLFRFRGCIHSEWIQDcDQCMiBAIBIEIB~CI|Côte d'Ivoire|_EsGCCGDOAEGEAGCEHECIEIDEHKDGGKAOFEbHPDVIRBHHANELAXDNFTHDCCQCCBIHIFCFGEIBKCGCACIBECEICFQDICGEC~GN|Guinea|xI8HKAOFECCCKBEAAFEAGCCAGFIBGGGCGCEAEDCFIHDFAFECCBAFGFDBBFEHGPHBBDCDBHBAFADHFADECIJMDBDAFBAIDGCGDIFGPADBFBDDBFJHJMHIDCFEBKBEFCIKGAGEEAECBGCCAI~GW|Guinea-Bissau|tK4HMCGAGCkBAAHBBCFDBDAFDFAHJLKHADGAEFEBE~LR|Liberia|nF6EBFCJDHGFGBIHCHBBBPFATIRQRKLOEGCGIKKKEAECKLBHEDGAEIGA~SL|Sierra Leone|nIyFKICGEEGCECQAGFEHBFEFAHGCJJHJBFDFFCNIJKDIBO~BF|Burkina Faso|rDwGBMGIAGQQCOGGKDIECGQIEISIMCEDOABJCHMNAHYFANFFJBDHFBRAHCHDHChBABLEPNGJAFFJEDIHE~CF|Central African Rep.|kRoDHBLCNCHBDFFAHEVJJCBBFLNEPCLIPGLFHJANNCNCLJJRBGAIJGHMAGJKCGBKAOGEKUQCEGEBEDaIIIKGBIGCUBSKOWKIOCCHMLAHDHCFGFQJKHAFOJIJGLOFEH~CG|Congo|yLmCBLFJDNBPALBHBFBFLJJJHTAPDHLHLNHEBGJAFHFCHIFDHHPUQMHMGGOCCKKJSBGKCOBOJMKYFENBFKCKYBQDQFCMKSMKOBOB~GA|Gabon|iHuBKAMBMCCABJGJOCGDJXKLCNBNFJRCJKBJNBFFILPLTUNSLUAGEGGQEOGCeAAY~GQ|Eq. Guinea|gGuBiBAAXdAFBDEGW~ZM|Zambia|mTlFKFIDMBMFIJGPDFDPEPFHFRKF7BPCNPBLHBHFBRPLLFBFEVCDAACHENCPDLMNQAgCqBABGEIDKCKBGIBAFKCMBIJQBMGEJQDGHIJQBBWFDNIDECUEYDIEOGCaEIB~MW|Malawi|wU3FSDEFIJGZFPGZGAIFINCZJDFNLMBOEKAIHEFBLKJGGSGIDQEQEGFQHK~MZ|Mozambique|0VlHOCYFGCOAGGMAWIQMEJBTEPAfEJFNHNLLTHVJVVHBNPHDBNKPEJAFEABTBHEDBHJHPFXLHFCHEBBJNABIDKAGCWDOJcUYGOECCMDGCOEOBaJGHCFEHERAAIBO8BQMJGCIDAHDJCNMLGOKEBaHOHGFAFaGQ~SZ|eSwatini|iU1QDJLBLMAGGIAGGAKBEJCH~AO|Angola|kI_CHDBDBJDBFQIIGEIH;2H5DICGAIC6BAGNGLEFILMCIEKDEGEKMCCEKABHYAALEHBLCLGHAXECIAOCIACFBJEJDHCFpBAA_BOPMLjBHvBCNKxCBBALINCLDJDBMESGSCKGSEIMMGKCOAMFGFMDMAEGIFUDOJMCE~BI|Burundi|iTvBAHEDCHFDHJFHJAAYFKMBGMMB~IL|Israel|qWuUDFFCDLEBDDBDKCAHJfBGJcGGBCGKEOCGIACEEAAHBD~LB|Lebanon|sW6UDABDHAIQKOIAEHJHFJ~MG|Madagascar|-e5HGHGNCXGHBJDFFMDFEPBHFDBRHVJbLlBHbHVPFRHLGPGDKBSHQAOCQKCAIKOCOFIDOASGMCMKAMEIEIAMMQMGKBIIBKOCMGKGJ~PS|Palestine|kW2TJBCEEEDCEMGBALBF~GM|Gambia|tKwIWAEGGAIFGAIEEFJDHAHEHDDADDRCCI~TN|Tunisia|-F-SHkBNIAEPMBQMMGQDSEKWKODAJQICDJJAJGDBRLJCJMAEJIDBNJFFFLHCHBJJD~DZ|Algeria|tFkRAEACAWgBQUCSGGKYICOKCKIaEEIFEFUBMHOUKWEMIUGiBEgBCKDUIUAIDOADJERFPLLCPQLADOHIjBGRCHDRCHDLCLHHMNAJIJKEQJILjClB5BnBbHVBBMHELEFKhCsBjCsBrCwB~JO|Jordan|mWoUEGWHoBWIXDDnBJUTFDDFPBDHHFVEBCKgBAICGAM~AE|United Arab Emirates|ogBkPECAFQEQAMBOOOMOOEHCPJABLEDJDAHFHAHDD7BKHUAE~QA|Qatar|4fwPBOGKGCGFALDLFAFE~KW|Kuwait|ge4SEJBDGNNBDKRCOUOB~IQ|Iraq|wYkUHYsBUIYBQKEMMIEWBIFKEMXOFCLLHDNOTYJKPBNGAAJMLLCNCNTlBC3BoBdOXG~OM|Oman|wiBmOAIGIAIKEDECMKAINMFODMBKLGFGDADHLBFHFHNJCDFBJCLBDJALFBJDDLAHFAHJDLALFJAFOPgB8BUOoBJO;mjBiQDIGGCBBHBD~VU|Vanuatu|woD9JMLFBFIAG;ooD5JBGBQKFEPFCDB~KH|Cambodia|kgC0HFYOQaESBQHKOSHENBXhBNKLVBRHPCHMJU~TH|Thailand|4hC-IRCZDNPGXRIRAEQRABVJdFPAPOAIRERKJMDKJFHLBBKPIDBHGDKJMJKDLBMCMGSIWMSHSAKBKNQDKGEISHMLQJQIEKWOCKIMEIFCLOAFVCRUMGDMCEGQBOPCTQPBRFH~LA|Laos|kjC8IRIJNPIGICSPQBUNQPCDFLBFETLBSGWNABMHGEISMCDKABWKEMPIRYAIRLFFFYLQXORONGNDT~MM|Myanmar|y-B4MLDJHNBJVHDKPMPILHRFDEJOPCJAJIRLRHVBQGOHMCWHKFYDaHQNJVNLCLEGaDSPYEGLENQBQIDAOKGBIEGAWQDKQAKMQBMaOODAMGEBIMAGLKDAPAPTPBXWEETMDFPQHIBQGAJRLDH~VN|Vietnam|mhCyGSIWCJMiBOCYDOEUFONONSPYXMGGMGHSXAHSLQKEQAUCQMKHSDBLIHWDbRPRDNOVUZSLMPIlBBhBPNXLPRXRHMGOPM~KP|North Korea|0xCwaEDHCHHFFANJDDDHFLDJDAJBBIBMJDDHBNAHJJAJCBBFBBEDAFEGIEEBCGMBELCHEQOWKOOIFSABKeIIMML~KR|South Korea|8uC0XKAIKOAICEEQXGLAXHJRDPHRBBKEQJUQENS~MN|Mongolia|82B6eUEmBQeKSFUAOJUAeFSOHMWUWHSBYDEPcHSEaCUBUJMJSAaDSGaCeOMBKFYCJPNTEHMEUDQIQHSNBFPCdBNFNNdHTJVEJCLLIHCHNFNJXHdAfHVJJGXAdMTEZDnBEXAJMJSLEXMbCXEFIIYNQbIRKDO~IN|India|68B2RCHFDALNEZNCLLPAJJPPEAVDFCHJFLgBDADLJKGMIAKSLCRATEBOHAPIHLOLLFDHMFDLINCPBHNAXDAPJJbNXXNLTNAHJFRFJBFPEZCPHRAhBLBHPGFRFHLHFRSJcHUFKJSFaDMRcHmBFaAYDUbLNCZYIIDGXSMOsBADQJKBQNIWWYBUWOUSUAOSMPKHMFSIIgBDWESQWXBPIJAJNCEVULcNLJHRUHSJaJcDMJOBYDSACIDMCKMECPADSHOEQBQACOHGQCSOYOQFOKKNHHWB~BD|Bangladesh|-5B4NANHECPFKBKDKHMRACHFLJEBBFCHCBQHOEMLGEIMGNMIMQHIACNUDSAMBJRHAFLKJEMEAMf~BT|Bhutan|q5BsRIFBNPAPCNDRIAEOOKGODMBID~NP|Nepal|i3BuRBJELBHRAXENCLKbEZKRKTIISMKIEQFULMDGJQDQHYDWB~PK|Pakistan|0wBmWRPVDfEHHGRILQJRLANRTNTTVXCVVOHCPKJEPrBALNPEFQNOlBDfAbBIWcMBIHEBSRIHMJKiBJUEKDGGMBaICQKMQACGQCGBIGAMIMMGHMUAGGBIKKBKDIKIWEYCKEMCOHGPgBH~AF|Afghanistan|ypBsXMAOFGBQGGBGIMAECCIIIKDBFGBBPIHIEICOKMBWAEFLBJDXBVDJHEHCJJJCHFFTAILLFHLALHFFCPBBFPAJLBPZHLCFFJETDhBKSSBOPCAOHQKKJEGOIaUHQCEKQCKGEQSECIKFGA~TJ|Tajikistan|sqBmXMWDOPEGKQBKMGMcGDJCFIAHFTEBLUCaFmBCERICMDBHELVALCNJHBHDHICQFCCGJEHHBHDBLAFHFCPFFC~KG|Kyrgyzstan|ssBuaEIMCiBFCMMEcHICiBAcBKHOBDFfJFHZBHNTENDTJEDFFlBBZGTBCMUDIGQBaQXKNFPISOFC~TM|Turkmenistan|6gBkaIGYEOFONKAWADKSIQMcLCPIDUCIDKTWNOJUJaHALFAJGBHRDDPJFPBDJPBTIBQNAXSPCVKNCHDNCNLRDDOEWPGGONAESUFQINMFKPDBPFO~IR|Iran|se2SLMAKFACOJQXKNUEOMIBMNGLYLQEGFWOGEHKHMDICYOICGFHJMJGAGNSDOJeDeGCESEOMOBIEOBWJQBYROACPHZFNKDJJIPANQBCNRRKJILSHCRIDCHbLHVlBGVEVCHaJCPBTJXGTQTGLSPaJBNGFH~SY|Syria|qWuUCEAIGKKIDIHABQGIEEGGAKIDWGKDQAYIKAYCLLJDCPHXrBTnBVVI~AM|Armenia|idoYHBHMAEHAFEDAHGNGCIDIcCEDIDDDKHFFIFKBAN~SE|Sweden|8G6kBKKQOGYLKBaOUUBGIFIecUWOOSAGMmBDCOMAcJeNCdGHhBFTNELfPnBRNbONUJRVVFHhBJRXCLPXAFSPWPe~BY|Belarus|0RkjBUFEDKCUDCJDFMLIDBDODGDHFPCDBEHGLRBFDAJHCRAFEHDHENAXETCNALFJAAIFKMEAIFIAIUAUIGKQIBIMEWI~UA|Ukraine|8TygBIAEEGBWCMJFDCFQBIHADYHQEMJMAeFAFHJELDFRBJFBHPBLFTBPFALBCDEFANEFDBCfEAITBFLPNHEJDJEGCEGEIACECCBMAEADCCEFEDIFEAGHGHCPGLBFDHAFDNBFDJGLANCHDBGJEEIGGEBFKSQKCCGJSKAMGOAUBYDOAIDIEGDSAIBAKGESC~PL|Poland|2O2hBAHGHAHLDGJAHKRBFJBRPGJDCTINDJCLDJIHDACJKPAAINCDFJEAGNCJGHMCIFKFIGEFMOGgBIYIUDCFUAYBkBAKBGF~AT|Austria|0KieBHLAEDFLDDRAJFPCbGDGTDDBLCJAHECEAEGCKFCGSBOEKAGDCCBOGCIKOFMIIAOFKCKDBBCH~HU|Hungary|6NoeKDCFLDJNLNPDLCPFFBRENIFCDGDCGMDEMACIKDIBQCCEIAKECBICGGGAWFEC~MD|Moldova|0QkeGEMCQFIBIFAFGDEHGDBDEBDALABCDBABDHDFFBBICKBIJMHIFGFC~RO|Romania|0RucKDKEIDAFJDFCDXLCPIVFJDdAPEHBDIDEEEDCHDJGBILEBGLIQEMOKOMEIEOBMAKFGEOCGEIAGBGFIHKLCHBJCH~LT|Lithuania|yQ4iBCHPHFJTHTAFGJCAGCGJCTEDQWGiBAUCCDKBUJ~LV|Latvia|iR-jBKFCHGLVHLDTKJCBETBhBAVFAQKMSIQPQAEQSEIDSFQA~EE|Estonia|wRmlBCDNLGRHFPARGHERDCMFBNGBMaGaCUDWC~DE|Germany|6I0hBGLFDGHGJBHILHBFCDDPDFDPDEFCJKDMHHJFBCNBBFEJANDRCBFJGFBVGDDPACOKObEJGAIDEEODWMAEGGSDIEEQAEDOKDIBMQDMEAHWDBHWEKGWHKF~BG|Bulgaria|mO0bEHICQDeAKEWGQHMBLHFNGLRCTFAJRBNIPFNABOJGCEBCEGIGJIBIGE~GR|Greece|uQiWBFdBAEXEEIKFQAQABDMC;sO6ZOAQGOHSCAKKDFNDBNCJAXDOLJBLAJKDDGLKJHDKJKFAJREGJLBIRNAPIHQDOHKJKAGIKCGGEAEOCIGKBEEEA~TR|Turkey|gcoXJDHGVCHDXBJAXHPAJEVFHEAJFFDDHKIILBRENLdBPKVCDHNDTMVALUNKKQLKWSeCIOmBBYMYGiBAiBNcHYESBYKUCUJEHBHOFIFNFGVDFMP;qQkaUGSBCHSFDDXBHFPJHICEECGOJE~AL|Albania|kNwZADFDBFHJDCAELIBICOCGBEBGIKCDGCEFEBCFBHCHIF~HR|Croatia|sKidGBOHSDGCGHGFHFHENARCJADDFEDHIHGHIFIFIHSFBDTILGRGPOECJIAILCFHFGAIOAECGBIAAEICCIQG~CH|Switzerland|gG2dADBDIDKAAHJDNCDHJADEJHJAJEFIJBAIQMBEKAGCQAEEWF~LU|Luxembourg|4DqfEDAHFBDCCMEA~BE|Belgium|8D4fDNDABLRKJBNKJIHADGQEOAUEMJMD~NL|Netherlands|qEuhBEHFRDFLAEVLELKTDNAKGSecIQA~PT|Portugal|zFmaGEIEGJMACCMAGJJFAPBBBJHBILFLIFDFFHAFHFJEJBEQBMJCDGCOIIAIEMAIDGAI~ES|Spain|1EmXAGGIEGHGGMHMICCKCCAQKGFKLABBLAFKHDFDAOHIcOYBcAWDQCgBBIHkBHIEWJYEALRNZDBFLLHPILLHDNNDNNZATALHHHJCFIFKTE~IE|Ireland|7D2hBENPRjBLbCQWJUcQOIEJDJMAQD~NC|New Caledonia|0nDlNQLKJHDJGNINMLODGKAKHKFGF~SB|Solomon Is.|qlDxGGFNAHMMDEB;ilD_FDDNSDMGAIPIJ;ykDlGHANCDECIODGDEF;4jD_EGFADPIJGHIECIFQH;miDrEIFDBHEHIAEMH~NZ|New Zealand|yuDhZHJJNPHBGHCKQFMVICIOGCQAMHOAEJINSJOIAMJOFGROTCOIFEPQFMBMIKBDRFLPCFFCJBD;iqDnbQMMKKOGGEKOKEHEHQIEHAJFHNPJHIJPAPFFNLTPJJDRALGVCDGKQaUMEQG~AU|Australia|q8CvZMBCXHFBPFGNNDANCLQBOLQAKOBUFKCQE;6uCjUTJRFDJFHRALBRENBNBLJFAJDJHNCNATMLEAMKCEEAICOBMJUDMAKHOAGHIDQJQDIKHHSKFGHAKJQBGDGCMEECKBMKOANIOSGIIQIKCEBQGMCEGGAKAWGKKGKKKCIAKOSIRKEHKGKKDCOKKGIKEAGIBAEKCKEOJMLMAMBDMKQIEBGIMMGKBSEAKPGMEMFMHQDGCMFMEIAECKJFJHHFACHFJHJCFQJQHKFOLGAKFEFSFOGEMEICMGQBIAGBMEQCEBGEKEMAGIGGJCLEBCHGJCLAHGNOGGHKHBHERCJGBGRBJGNWJOJMHBDMNITIEIJEEEVOLKHQPEPCJBNKPBRDJDPALDNHRPJHPFJFRHJDNDNCFLHVARHJHLHPILECKJDRNRGJCLCTGLMDQDKJITCGKDOJNRDMMCMIKBOPRLFHPPIAMLOJIEEZMNATKjBBZFVHTC~LK|Sri Lanka|kzB2EDTHFRDHQDcIgBOJKNKV~CN|China|ukCsLPGBSKIWGMAEHHHFLPJ;myBwaBKOGRiBmBIMEOkBoBFKKCUQAQOICENSJcHOPHXGHYDcBYLMDKRKLYAoBDaEUDeLYAKFWKgBIeAYIOKOGBIHIMMKBWDUKeIOOOGeCQBCGROPIPHTELDDIOUKQYHcMAKSUKIAKJGQKYCcCeFQHOTGHINIRiBHYNIReASIgBGJRHHFVNTXERFGRDXJAAJLMHLdHCJRAHGNNVJPNbFPHTFKKDIQMLKPFXNLLTBJJMLQDAJQDWOSHOACLbDJLRJJNUJITMROPAPLDELMFDPDPLBNTPbRXbRbPVBLJHGLHbJTDHVJAFOGIbGHBVEHICMREJIPLTBPAJDJDCVJABEAKPFHCPIGQLEDUVDCYUQAQAQJEFMLAVCIIJONJPGXNRNPBHELCNEJFNNBQLDVCXEPIPEFKLETMPGHDbOTMDWOBAKHKCQVYfIFQNIDGDMCILEHBDSGGDEUKOEUDIOaCGIgBKEG~TW|Taiwan|ksCoPLfJPJQBQMSQQKFDL~IT|Italy|wGqdMBECUEEFcFBJEHPCPFCJBFGJSJKPWPQAGFFDSFOFSJCDDHLKPCJLQHBJJBJPHBAGEMEEHKFKHEFILEJINCPIRONKFUJCPIJDJHJBEILEDOGGFIAGKDKAKIEDKAEIOBKEAI;oJ6XOCFPCFDJPIJCbKEKWBWC;uFyZKGMNBZJAHFHGAYDMKB~DK|Denmark|mGsiBLDPEHKAUEGEGSCIEQGBJDFCFKBDHFCNNEJ;4HijBGJLPVMBIeG~GB|United Kingdom|7D2hBPELAEKDKSCULJN;9BshBEMNMXEFGIIFGLJAUJKGUQQQAYAVTUCWADPRRUBCBSXOBMXGHYDBLJFIJRJbAhBFJELJRCNFLEeUSEfEFIWGLKEOeB~IS|Iceland|hJypBDNWNZN5BNRDZC3BIUIrBKkBEAGpBEMOgBCeNeMaFgBKiBA~AZ|Azerbaijan|gdmaGBOLIAEEMIKJKNKBGDPBDPDHFDAJFALKIKFGHBXNAOJCHGGGJIEEHEDEEEQFKACCJKGE;6cmYLEJIDIEAGDIAADIL~GE|Georgia|gZkbCEQDeDcJCBMCUDGHMDFDKJBBJAPGDDbBTKTBCKDMLILCFG~PH|Philippines|wrC-HJQSBGFDRJK;0sCoGEGCMMADLQSBRHFFNFFLOEG;gvCoFCLALFRHUHJGNFJXMFOGKLIFHJCNLDGIQMGMIGJQGEKOABQQJCJCH;iqC6FZRKOOMMOKUEPNLJN;usCsLBHGNDPLHDPEPMBICaJBLGDBJPKHMDHNMRDJGCIGEFGBHJMDIAUIHCgBGSMAMFGGCF;osCkHBKMFMAAHJJLFAKAK;uuC0HGXPGAFGLJFAOFCDMMBAILQSBGF~MY|Malaysia|y-BiEECQHCJMCGIGBMLILANBJCFCLIFGRAFNBRQXQBKLMBSHKCODK;2pCyCREVAHVHHJbPDRGJBLJLCNDNKBOOFQEEQIEYEOQKMKJEGIACOCIOOKQIAKJCHMFSFBHNAEJNH~BN|Brunei|moCsDBHBNHADFJKIISK~SI|Slovenia|0IidQBKGSAEEEBEFPFBHHBADHAFCDBNAECDICK~FI|Finland|8RmrBDNgBNRPWVNRSNHLeNHJRLpBZjBBjBFfFLMTGEUHSIMSMuBWOEBIbKFIBedObKMGYLaCUDUIKOeIaHHN~SK|Slovakia|kO2eFFDHDBVGFAFFHBBCJDHABDPBHCJEBICCCEIAICACEACGEAEEGAABIEKHMEKBOEUH~CZ|Czechia|sJ-fKFOBAFKDEGOBAHQAKJFADDDABFDAABHBHABDJEJBNGHALHNGLIJEBKDGQEGEQEEEGBIC~ER|Eritrea|4WgJBIKeCOGGOCKMMXGRKJcRKLMLGFKFFDHAHIHMHGFGRINADELDLKFPXE~JP|Japan|24CwYRTAVHPEJJNZHjBBbVNGAQjBDVJXAUNNhBLJJIESLGHOUGKMUMOMoBGWDUkBOJeUKIOYDYIMWEKbAP;s6CwbOIEVbFRTfOJVVADUKOWCGcGQWVQFOD;4yC-UKMMDIKOFEFLLHGJDFLLGAK~PY|Paraguay|rkBzMGJAbUDIEOFEFCRCHIAGEIDALBLDJDRRPPBVCTGUeDITIXQPClBiBIWAMKSkBGSBSJAF~YE|Yemen|wgB8LQfGNNFDJAFTHfJRNJBFCJHNDPBFADFFABFJAFBNAFMCMDGDOFIECBICEAIIIBIGKIFGCWAEBUBICEFKCOWSI6BI~SA|Saudi Arabia|8VsSWDIGEIQCEGGETUoBKEEYFeN4BnBmBBSBEJOCIRKDEHOHAHBHCFGFEFCDGDGAEHADIT8BJEEKNNnB7BT5BHRHNVJBDGHBTCDCVAFBHGFJCHHHBKHGAIJGLSFQNOHCNUBOCMLWJIJEFMAEFKFEHQLQJOJAEKAIEI~AQ|Antarctica|te3wBKAeEeDaJILCHCJfFfFlBDpBDvBAZIEIqBGSGMIKIMGMK;tpBlyBuBAqBBQIKIUHFJFJpBCrBAXGACLE;luBxsBOCWAGKCIAQKKSCMHEFIJIHEJEHDHFHXBVDZAKIXBVDPGAIWI;9_B9sBMEaDcAWDWCMJPCXBXCbBTEJI;zsChuBEIYDaDYELFRFbCTG;xvC9tBOGUFgBHLCZCbE;pmDjxBMImBDUFOFGJlBBZGLIBALG;wwD90BApD_gHAAqDCAQMkBHECUGEACAcHaIEA6BEUDKBeH4BDuBFsCF6BG2CDwBF0BG4BGEItCChCEPI1BEEKIIGGDKfEPIdGwBBuBEeFiBGiBGQIHIZEbGpBCjBClBCNIZGPIFWKBSFiBCgBCQHgBCaEaGWGeCAIHIGGaEMFeEYEcAaCcGWEYEQBOAcCcDaAcEaBeBcAcAeAcAUGYEaDYCWIMFIHMFUGYHcBWFeCYEeBcBcDKINIJGXCLIDGHQQDaAaAYBUFIHcAaCaEaCUDaCSOQHWDaCQHaAYBYFQIIIUHcCUDOHaCUEWGYCcEaCSEMGGKDIFIFGFIFIAICIIGIKEIDIBIIIMGMIOGQGIIMGMGUAMGOEQCOGMGQCMDHHTFHDPEPBNDNFJFBHAHKFNDRBLFLFLJDHIHKFQDQFIHEHGHKFGHCRGHCHGHBJLHLFZDHFNHdFZDXDbDPHfBjBCfBfAGHeDWFMFVFhBCbFBHAHYFEHYHsBBkBFcFkBFyBDwBDiBFmBHUHKHYGgBGkBGqBGiBGyBAyBBoBFMIcG0BCmBEmBEqBCsBEgBGPGHIAGlBApBDlBAFICQKEcEiBEYGYGSIcEaCOCgBCcCaEYEWGcGSGSGGIVEIIOIUCWGUGQIKKOEYAKHYAAIKIWBGHYBaEYCWAKHWGUEWCWCWGWCQGMGQDUCQJKFYEIIUEaAIHQIWCYAWAWBWBIFOFWEWAYAWAUEWCQGUCUCQGKMMGUDIFSDUAOFOFWGGISEWGSCYEQEQGQESBSGOGSASECISGQCUESCSBUBQDCJQFMFYBOFQFUAQESISDUBSDUAUAQVADBJTDPHEHWADHJFHJOFYBWEMIGIMGMGEGMKMCWCUCUCKIGIOIUEQEMIMCOEUBSCUCWAOEKOIFIJSBSBUCUBSAOCQBQDSEWASCUBOGKGOGYOOBOFOFaLUBSAWEUCSGMGYAOEQDKFOFWAODYFYBWCQGMGSCSBWBSCSASBSBSEWEUAWAUCSCEKCIMFEHGHIHSDWCaASCaAUAaAWBOFDHMFWDWFaDcBUDWAOGSDOFSFYBYBKHWDQHWBWAWBYAYAWDWDUDOFBHJFJJFFJJZBLHZDJHLFPHHHDFBJAHMHEFIHmBBIJjBBdDlBBRJDJHHJFaHKHSHYFcFeFuBFKJ6BDEBOF4BEuBFiBD~CY|Cyprus|uU-VEAGCEACBABEAECCAABTHJCDIIA~MA|Morocco|rBgWINCLGTGDDHZDJHJBBNXHFJRFTBfPAVBAALLAFDJAHCPBFPFBJXbVFbHHDHrBBAKIGGKAGGOMOGCGMAKIOMGOUACKGSCQOKGQQDaIQCMMMUKQIOUGOOAMJUCUDIA~EG|Egypt|iX4NvCAtCAvCAAqCAmCFQGODIIKaAUFUFIBQGIGSCODGJEIQFQAKEKbCFFHDPDJFDFIJINeBBIVMTQfIJGLSVDBANYRED~LY|Libya|0P4NAnBVABHvCmBtCmBTJPHJKfKHMPKJDHKAKLOIIBMEMBIESBIFSKECKBIMIGGKGCOYFICQDaHKRSDcHWJKEKKFQGIQKMCcDGHIAGDUBGFHJEHFNGPAlCApC~ET|Ethiopia|8dgF3B7BZARNNBDFNAHIRJFHNCDCFAFAXQNAHIAKJELWHEDIJKLCGMKAEGASGUIGCIKQMKIUCQYDGQMJMEEDOASHGFIFILIHHHFJADCFKBGCEDDFGLIJIFgCXSA~DJ|Djibouti|wa6HIAGEEFAHLFIDFLDEFBJCBGAEGKII~UG|Uganda|mVRnBBVAHBLFDCAOEICQEKIKIEGIHCAYIGODQEOAMKKNCJIXFNJNFHAT~RW|Rwanda|gTVILALFBLCFLLCCKECAMGGEBMG~BA|Bosnia and Herz.|0L2aRGHIHGHGFIHIEIGDEEKASBOAIDIAFJKHBHFBDBFDBJ~MK|North Macedonia|gOuaKFCNDADDJCHFNBHGBICICBCGMCEAGCKA~RS|Serbia|4L2cQGMBMHCFMDCHKFIEEBDDEDFDCHKHHFDFCBBDJAFBBCECCGDADEBADEBADEDBBFDBACFEHCBEFCGCCIJIGKHAIGFGFI~ME|Montenegro|yM0aFBBEHJCFDCFGHECECKGEECGBCDIBGDABDD~XK|Kosovo|8MmaBGDCDGEEECCGECEDCAEDCAEDEABFDBCBDALBBFBC~TT|Trinidad and Tobago|xmB4GMCEAAPRBBCEGAI~SS|S. Sudan|oTmCPOFIJDJCFDHCLQDINGFMHKNKAGJINIGCGEGSGKOCEFKJGBGCOAEDUAAEKECGIEQLMCKOKMBMDGMAAEKABPCNKHCFAJEAAPDFJAFLMBKJEHIDMVNNLJLJNAPDNEHF";
  // === WAILS INGAME DATA END ===

  const WIG_CSS = `#wig { --background: #070405; --card: #0f0809; --popover: #140b0d; --secondary: #1a0f11; --muted: #1a0f11; --accent: #211315; --border: #2b1a1d; --input: #3a2226; --ring-soft: rgba(239, 231, 230, 0.1); --primary: #e5352a; --primary-hi: #ff5b4f; --foreground: #efe7e6; --muted-foreground: #a79a9b; --chart-1: #ea3b2e; --chart-3: #ff8866; --sidebar: #080405; --sidebar-border: #241315; --emerald-400: #34d399; --emerald-500: #10b981; --orange-400: #fb923c; --sky-500: #0ea5e9; --red-500: #ef4444; --amber-500: #f59e0b; --font: "Geist", "Segoe UI", system-ui, sans-serif; --mono: "Geist Mono", ui-monospace, Consolas, monospace; --s: 1; }
  #wig, #wig * { box-sizing: border-box; }
  #wig button, #wig input, #wig textarea {font: inherit; color: inherit;}
  #wig button {cursor: pointer;}
  #wig svg.i {width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;}
  #wig svg.i.xs {width: 12px; height: 12px;}
  #wig svg.i.sm {width: 14px; height: 14px;}
  #wig svg.i.md {width: 15px; height: 15px;}
  #wig svg.i.lg {width: 24px; height: 24px;}
  #wig .mono {font-family: var(--mono);}
  #wig .muted {color: var(--muted-foreground);}
  #wig .num {font-variant-numeric: tabular-nums;}
  #wig .trunc {overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;}
  #wig .grow {flex: 1; min-width: 0;}
  #wig .xs {font-size: 12px;}
  #wig .win {position: absolute; left: 10%; top: 10%; width: 80%; height: 80%; display: grid; grid-template-columns: 240px minmax(0, 1fr); overflow: hidden; border-radius: 14px; background: var(--background); box-shadow: 0 0 0 1px var(--ring-soft), 0 30px 80px rgba(0, 0, 0, 0.5); transition: opacity 160ms ease, transform 200ms ease;}
  #wig .win.closed {display: none;}
  #wig .side {display: flex; flex-direction: column; min-height: 0; padding: 8px; border-right: 1px solid var(--sidebar-border); background: radial-gradient(circle at 0 18%, rgba(229, 53, 42, 0.13), transparent 36%), var(--sidebar);}
  #wig .side-head {display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 8px; border-radius: 10px;}
  #wig .logo {width: 32px; height: 32px; flex: none; display: block; object-fit: contain;}
  #wig .side-head b {display: block; font-size: 14px; font-weight: 600; line-height: 1.25;}
  #wig .side-head small {display: block; font-size: 12px; color: var(--muted-foreground); line-height: 1.25;}
  #wig .side-group {padding: 8px 0; margin-top: 8px;}
  #wig .side-label {height: 32px; display: flex; align-items: center; padding: 0 8px; font-size: 12px; font-weight: 500; color: var(--muted-foreground);}
  #wig .nav {display: flex; flex-direction: column; gap: 4px;}
  #wig .nav button {position: relative; height: 32px; display: flex; align-items: center; gap: 8px; padding: 0 8px; border: 0; border-radius: 10px; background: transparent; font-size: 14px; text-align: left; transition: background-color 150ms, box-shadow 150ms;}
  #wig .nav button:hover:not(.on) {background: rgba(34, 13, 11, 0.78); box-shadow: inset 0 0 0 1px rgba(229, 53, 42, 0.2), inset 0 0 16px rgba(229, 53, 42, 0.035);}
  #wig .nav button.on {background: rgba(37, 10, 8, 0.88); box-shadow: inset 0 0 0 1px rgba(229, 53, 42, 0.38), inset 0 0 20px rgba(229, 53, 42, 0.055); font-weight: 500;}
  #wig .side-foot {margin-top: auto;}
  #wig .nav-user {display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 8px; border-radius: 10px;}
  #wig .nav-user b {display: block; font-size: 14px; font-weight: 600; line-height: 1.25;}
  #wig .nav-user small {display: block; font-size: 12px; color: var(--muted-foreground); line-height: 1.25;}
  #wig .user-avatar {width: 32px; height: 32px; border-radius: 10px; flex: none; display: grid; place-items: center; background: linear-gradient(135deg, rgba(244, 63, 94, 0.3), rgba(249, 115, 22, 0.2)); color: #ffe4e6; font-size: 12px; font-weight: 600;}
  #wig .user-avatar.pic {position: relative; overflow: hidden;}
  #wig .user-avatar.pic img {position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;}
  #wig .main {display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; background-image: radial-gradient(60% 340px at 78% 0, rgba(229, 53, 42, 0.09), transparent 70%);}
  #wig .server-bar {display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 24px; border-bottom: 1px solid var(--border); flex: none;}
  #wig .server-bar p {margin: 4px 0 0; font: 400 12px var(--mono); color: var(--muted-foreground);}
  #wig .page-title {display: flex; align-items: center; gap: 10px; margin: 0; font-size: 20px; font-weight: 700; line-height: 1.3;}
  #wig .page-title::before {content: ""; width: 3px; height: 20px; border-radius: 2px; background: var(--primary); flex: none;}
  #wig .views {flex: 1; min-height: 0; position: relative;}
  #wig .view {position: absolute; inset: 0; display: none; overflow-y: auto;}
  #wig .view.on {display: block;}
  #wig .view.fill.on {display: flex; flex-direction: column; overflow: hidden;}
  #wig .page {display: flex; flex-direction: column; gap: 16px; padding: 0 24px 24px; min-height: 100%;}
  #wig .view.fill .page {flex: 1; min-height: 0;}
  #wig .page-head {display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 20px 0; border-bottom: 1px solid var(--border);}
  #wig .page-head .desc {margin: 4px 0 0; font-size: 14px; color: var(--muted-foreground);}
  #wig .card {display: flex; flex-direction: column; gap: 16px; padding: 16px 0; overflow: hidden; border-radius: 14px; background: var(--card); box-shadow: 0 0 0 1px var(--ring-soft);}
  #wig .card.p0 {padding: 0; gap: 0;}
  #wig .card-header {padding: 0 16px;}
  #wig .card-title {font-size: 16px; font-weight: 500; line-height: 1.35;}
  #wig .card-desc {font-size: 14px; color: var(--muted-foreground);}
  #wig .card-content {padding: 0 16px;}
  #wig .bordered {border: 1px solid var(--border); border-radius: 10px; overflow: hidden;}
  #wig .badge {display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 20px; padding: 0 8px; border: 1px solid var(--border); border-radius: 8px; font-size: 12px; font-weight: 500; white-space: nowrap; flex: none;}
  #wig .badge.b-muted {border-color: rgba(167, 154, 155, 0.3); color: var(--muted-foreground);}
  #wig .badge.b-sky {border-color: rgba(14, 165, 233, 0.4); color: var(--sky-500);}
  #wig .badge.b-emerald {border-color: rgba(16, 185, 129, 0.4); color: var(--emerald-500);}
  #wig .badge.b-amber {border-color: rgba(245, 158, 11, 0.4); color: var(--amber-500);}
  #wig .badge.b-primary {border-color: rgba(229, 53, 42, 0.5); color: var(--primary);}
  #wig .badge.b-red {border-color: rgba(220, 38, 38, 0.6); color: var(--red-500);}
  #wig .badge.cap {text-transform: capitalize;}
  #wig .btn {display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 10px; border: 1px solid transparent; border-radius: 10px; background: var(--primary); color: #fff; font-size: 14px; font-weight: 500; white-space: nowrap; transition: background-color 150ms, border-color 150ms; flex: none;}
  #wig .btn:hover {background: rgba(229, 53, 42, 0.8);}
  #wig .btn:active {transform: translateY(1px);}
  #wig .btn[disabled] {opacity: 0.5; pointer-events: none;}
  #wig .btn.outline {border-color: var(--input); background: rgba(58, 34, 38, 0.3); color: var(--foreground);}
  #wig .btn.outline:hover {background: rgba(58, 34, 38, 0.5);}
  #wig .btn.ghost {background: transparent; color: var(--foreground);}
  #wig .btn.ghost:hover {background: rgba(26, 15, 17, 0.5);}
  #wig .btn.destructive {background: rgba(229, 53, 42, 0.2); color: var(--primary);}
  #wig .btn.destructive:hover {background: rgba(229, 53, 42, 0.3);}
  #wig .btn.sm {height: 28px; padding: 0 10px; border-radius: 10px; font-size: 12.8px; gap: 4px;}
  #wig .btn.xs {height: 24px; padding: 0 8px; border-radius: 10px; font-size: 12px; gap: 4px;}
  #wig .btn.icon-sm {width: 28px; height: 28px; padding: 0; border-radius: 10px;}
  #wig .btn.lg {height: 44px; padding: 0 20px; border-radius: 12px;}
  #wig .btn.full {width: 100%;}
  #wig .t-destructive {color: var(--primary) !important;}
  #wig .input {height: 32px; width: 100%; padding: 0 10px; border: 1px solid var(--input); border-radius: 10px; background: rgba(58, 34, 38, 0.3); color: var(--foreground); font-size: 14px; outline: none; transition: border-color 150ms, box-shadow 150ms;}
  #wig .input::placeholder, #wig textarea::placeholder {color: var(--muted-foreground);}
  #wig .input:focus, #wig textarea.input:focus {border-color: var(--primary-hi); box-shadow: 0 0 0 3px rgba(255, 91, 79, 0.5);}
  #wig textarea.input {height: auto; min-height: 64px; padding: 8px 10px; resize: none; line-height: 1.45;}
  #wig .search-wrap {position: relative; max-width: 384px; width: 100%;}
  #wig .search-wrap svg {position: absolute; left: 10px; top: 8px; color: var(--muted-foreground); pointer-events: none;}
  #wig .search-wrap .input {padding-left: 32px;}
  #wig .tabs {display: inline-flex; align-items: center; align-self: flex-start; height: 32px; padding: 3px; border-radius: 10px; background: var(--muted); color: var(--muted-foreground);}
  #wig .tabs button {height: 100%; display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--muted-foreground); font-size: 14px; font-weight: 500; white-space: nowrap;}
  #wig .tabs button:hover {color: var(--foreground);}
  #wig .tabs button.on {border-color: var(--input); background: rgba(58, 34, 38, 0.3); color: var(--foreground); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);}
  #wig .progress {height: 6px; flex: 1; border-radius: 999px; background: var(--muted); overflow: hidden;}
  #wig .progress > b {display: block; height: 100%; background: var(--primary); transition: width 0.4s;}
  #wig .progress.thin {height: 4px;}
  #wig .checkbox {width: 16px; height: 16px; flex: none; display: grid; place-items: center; border: 1px solid var(--input); border-radius: 4px; background: rgba(58, 34, 38, 0.3); color: transparent;}
  #wig .checkbox.on {border-color: var(--primary); background: var(--primary); color: #fff;}
  #wig .checkbox svg {width: 12px; height: 12px; stroke-width: 3;}
  #wig table.tbl {width: 100%; border-collapse: collapse; font-size: 14px;}
  #wig .tbl th {height: 40px; padding: 0 8px; text-align: left; font-weight: 500; white-space: nowrap; border-bottom: 1px solid var(--border);}
  #wig .tbl td {padding: 8px; vertical-align: middle; white-space: nowrap; border-bottom: 1px solid var(--border);}
  #wig .tbl tbody tr:last-child td {border-bottom: 0;}
  #wig .tbl tbody tr {transition: background-color 150ms;}
  #wig .tbl tbody tr:hover {background: rgba(26, 15, 17, 0.5);}
  #wig .tbl tr.click {cursor: pointer;}
  #wig .tbl .right {text-align: right;}
  #wig .tbl .stack span {display: block;}
  #wig .empty-row {padding: 32px; text-align: center; font-size: 14px; color: var(--muted-foreground);}
  #wig .grid-cards {display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px;}
  #wig .lp {transition: box-shadow 150ms;}
  #wig .lp:hover {box-shadow: 0 0 0 1px rgba(229, 53, 42, 0.4);}
  #wig .shot {position: relative; display: block; width: 100%; aspect-ratio: 16 / 9; padding: 0; border: 0; overflow: hidden; background: rgba(0, 0, 0, 0.5); text-align: left;}
  #wig .pill {position: absolute; z-index: 2; display: inline-flex; align-items: center; gap: 8px; padding: 4px 10px; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; background: rgba(0, 0, 0, 0.55); backdrop-filter: blur(4px); font-size: 11px; font-weight: 600; white-space: nowrap; max-width: calc(100% - 96px); overflow: hidden; text-overflow: ellipsis;}
  #wig .pill.tl {left: 8px; top: 8px; font-variant-numeric: tabular-nums;}
  #wig .pill.bl {left: 8px; bottom: 8px; font-weight: 500;}
  #wig .pill .fps {color: var(--emerald-400);}
  #wig .pill .ping {color: var(--orange-400);}
  #wig .pill .sep {width: 1px; height: 12px; background: rgba(255, 255, 255, 0.15);}
  #wig .shot .tr {position: absolute; right: 8px; top: 8px; z-index: 2; border-radius: 999px; background: rgba(0, 0, 0, 0.6); backdrop-filter: blur(4px);}
  #wig .lp-foot {display: flex; align-items: center; gap: 8px; padding: 10px 12px;}
  #wig .lp-foot .meta {min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; cursor: pointer;}
  #wig .lp-foot .hp {display: flex; align-items: center; gap: 8px;}
  #wig .lp-foot .hp span {width: 28px; text-align: right; font-size: 11px; color: var(--muted-foreground); font-variant-numeric: tabular-nums;}
  #wig .lp-foot .what {display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted-foreground);}
  #wig .view-toggle {display: flex; padding: 2px; border: 1px solid var(--border); border-radius: 10px;}
  #wig .view-toggle button {display: flex; align-items: center; gap: 6px; padding: 4px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--muted-foreground); font-size: 12px; font-weight: 500;}
  #wig .view-toggle button:hover {color: var(--foreground);}
  #wig .view-toggle button.on {background: var(--primary); color: #fff;}
  #wig .sv {padding: 0; gap: 0;}
  #wig .sv-media {position: relative; display: flex; align-items: center; justify-content: center; aspect-ratio: 16 / 9; overflow: hidden; background: rgba(0, 0, 0, 0.5);}
  #wig .sv-media.large {aspect-ratio: auto; height: 560px;}
  #wig .glassy {border: 1px solid var(--border); background: rgba(20, 11, 13, 0.85); backdrop-filter: blur(12px); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);}
  #wig .sv-metrics {position: absolute; left: 8px; top: 8px; z-index: 10; display: flex; align-items: center; gap: 8px; padding: 4px 10px; border-radius: 8px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;}
  #wig .sv-metrics .sep {width: 1px; height: 12px; background: var(--border);}
  #wig .sv-tr {position: absolute; right: 8px; top: 8px; z-index: 20; display: flex; align-items: center; gap: 4px;}
  #wig .sv-q {width: 24px; height: 24px; display: grid; place-items: center; border-radius: 8px; font: 500 12px var(--mono);}
  #wig .sv-q:hover {background: var(--accent);}
  #wig .sv-name {position: absolute; left: 8px; bottom: 8px; z-index: 10; max-width: calc(100% - 7rem); padding: 4px 10px; border-radius: 8px; font-size: 11px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;}
  #wig .sv-actions {position: absolute; right: 12px; bottom: 8px; z-index: 20; display: flex; align-items: center; gap: 4px; padding: 4px; border-radius: 10px;}
  #wig .sv-actions .divider {width: 1px; height: 16px; background: var(--border);}
  #wig .sv-ban {color: #f87171 !important;}
  #wig .sv-ban:hover {background: rgba(239, 68, 68, 0.15) !important; color: #fca5a5 !important;}
  #wig .sv-kick {color: var(--orange-400) !important;}
  #wig .sv-kick:hover {background: rgba(249, 115, 22, 0.15) !important; color: #fdba74 !important;}
  #wig .live-badge {border-color: rgba(229, 53, 42, 0.5); color: var(--primary); background: rgba(20, 11, 13, 0.85); backdrop-filter: blur(12px);}
  #wig .ms {display: flex; gap: 16px;}
  #wig .ms-main {flex: 1; min-width: 0;}
  #wig .ms-side {width: 288px; flex: none; display: flex; flex-direction: column; gap: 12px;}
  #wig .ms-grid {display: grid; gap: 12px;}
  #wig .ms-empty {height: 256px; display: flex; align-items: center; justify-content: center; border: 1px solid var(--border); border-radius: 10px; font-size: 14px; color: var(--muted-foreground);}
  #wig .ms-list {display: flex; flex-direction: column; gap: 2px; max-height: 560px; overflow-y: auto; padding: 4px; border: 1px solid var(--border); border-radius: 10px;}
  #wig .ms-list label {display: flex; align-items: center; gap: 8px; padding: 6px 8px; font-size: 14px; border-radius: 6px; cursor: pointer;}
  #wig .ms-list label:hover {background: rgba(26, 15, 17, 0.5);}
  #wig .ms-list label.off {opacity: 0.5; cursor: not-allowed;}
  #wig .glass {border: 1px solid var(--border); border-radius: 12px; background: rgba(20, 11, 13, 0.9); color: var(--foreground); box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.4); backdrop-filter: blur(12px);}
  #wig .solid {border-radius: 14px; background: var(--card); box-shadow: 0 0 0 1px var(--ring-soft), 0 12px 30px rgba(0, 0, 0, 0.35);}
  #wig .stage {position: relative; flex: 1; min-height: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: #000;}
  #wig .mapwrap {position: relative; flex: 1; min-height: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: #0e1a1f; cursor: grab;}
  #wig .mapwrap.dragging {cursor: grabbing;}
  #wig .mapworld {position: absolute; left: 0; top: 0; width: 4096px; height: 4096px; transform-origin: 0 0; --inv: 1;}
  #wig .mapworld img {position: absolute; width: 256px; height: 256px; user-select: none; pointer-events: none; -webkit-user-drag: none;}
  #wig .blip {position: absolute; z-index: 2; width: 22px; height: 22px; padding: 0; border: 0; background: transparent; transform: translate(-50%, -50%) scale(var(--inv)); cursor: pointer;}
  #wig .blip svg {width: 22px; height: 22px; transform: rotate(var(--h)); filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.8));}
  #wig .blip svg path {fill: var(--c, #efe7e6); stroke: #070405; stroke-width: 1.5; stroke-linejoin: round;}
  #wig .blip.sel {z-index: 3;}
  #wig .blip.sel svg path {fill: #fff; stroke: var(--primary); stroke-width: 2.4;}
  #wig .blip-label {position: absolute; z-index: 3; height: 24px; display: flex; align-items: center; padding: 0 9px; border-radius: 6px; background: var(--popover); box-shadow: 0 0 0 1px var(--ring-soft); font-size: 12px; font-weight: 500; white-space: nowrap; pointer-events: none; transform: translate(-50%, 14px) scale(var(--inv)); transform-origin: 50% 0;}
  #wig .m-panel {position: absolute; top: 12px; left: 12px; bottom: 12px; z-index: 4; width: 270px; display: flex; flex-direction: column; overflow: hidden; cursor: default;}
  #wig .m-head {display: flex; align-items: center; justify-content: space-between; padding: 14px 14px 10px;}
  #wig .m-head b {font-size: 14px; font-weight: 500;}
  #wig .m-search {padding: 0 12px 10px;}
  #wig .m-list {flex: 1; min-height: 0; overflow-y: auto; padding: 0 12px 8px;}
  #wig .m-row {display: flex; align-items: center; gap: 10px; min-height: 42px; border-top: 1px solid var(--border); cursor: pointer;}
  #wig .m-row:hover .nm, #wig .m-row.on .nm {color: #ff8a80;}
  #wig .m-row .id {width: 24px; flex: none; font-size: 12px; color: var(--muted-foreground); font-variant-numeric: tabular-nums;}
  #wig .m-row .nm {flex: 1; min-width: 0; font-size: 14px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .m-tools {position: absolute; top: 12px; right: 12px; z-index: 4; display: flex; align-items: flex-start; gap: 8px; cursor: default;}
  #wig .m-tools .tabs {background: var(--card); box-shadow: 0 0 0 1px var(--ring-soft);}
  #wig .m-zoom {display: flex; flex-direction: column; overflow: hidden; border-radius: 10px; background: var(--card); box-shadow: 0 0 0 1px var(--ring-soft);}
  #wig .m-zoom button {width: 36px; height: 36px; display: grid; place-items: center; border: 0; background: transparent; color: var(--foreground);}
  #wig .m-zoom button + button {border-top: 1px solid var(--border);}
  #wig .m-zoom button:hover {background: var(--accent);}
  #wig .m-card {position: absolute; right: 12px; bottom: 12px; z-index: 4; width: 330px; display: flex; flex-direction: column; gap: 12px; padding: 14px; cursor: default;}
  #wig .m-card .top {display: flex; align-items: center; gap: 12px;}
  #wig .m-card .acts {display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;}
  #wig .loading-veil {position: absolute; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center; background: rgba(7, 4, 5, 0.7); pointer-events: none;}
  #wig .loading-veil .glass {display: flex; align-items: center; gap: 12px; padding: 12px 16px; font-size: 14px;}
  #wig .spin {animation: spin 1s linear infinite; color: var(--primary);}
  @keyframes spin { to { transform: rotate(360deg); }
   }
  #wig .dock {width: 416px; max-width: calc(100% - 24px); max-height: 100%; display: flex; flex-direction: column; overflow: hidden;}
  #wig .dock-head {display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid var(--border);}
  #wig .dock-head p {margin: 0; flex: 1; min-width: 0; text-align: center; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .status-tag {flex: none; padding: 2px 8px; border-radius: 6px; background: var(--muted); font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase;}
  #wig .dock-body {min-height: 0; flex: 1; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; padding: 12px;}
  #wig .dock-body > * {flex: none;}
  #wig .pair {display: flex; gap: 8px;}
  #wig .pair .btn {flex: 1;}
  #wig .hotspot-box {padding: 10px; border: 1px solid rgba(229, 53, 42, 0.35); border-radius: 10px; background: rgba(229, 53, 42, 0.1);}
  #wig .hotspot-box p {display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; font-weight: 600; color: var(--primary);}
  #wig .hotspot-box .chips {display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px;}
  #wig .hotspot-box .chips button {padding: 4px 10px; border: 0; border-radius: 6px; background: var(--secondary); box-shadow: 0 0 0 1px var(--border); font-size: 12px;}
  #wig .coord-copy {display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; padding: 8px 12px; border: 0; border-radius: 10px; background: var(--secondary); font: 400 12px var(--mono); text-align: left;}
  #wig .coord-copy:hover {background: var(--accent);}
  #wig .facts {display: grid; grid-template-columns: 1fr 1fr; gap: 8px;}
  #wig .fact {min-width: 0; padding: 8px 12px; border-radius: 10px; background: var(--secondary);}
  #wig .fact .lbl {display: flex; align-items: center; justify-content: space-between; gap: 4px; font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .fact .lbl > span {display: flex; align-items: center; gap: 4px;}
  #wig .fact .lbl b {font: 400 12px var(--mono); letter-spacing: normal; text-transform: none; color: var(--foreground);}
  #wig .fact .meter {height: 6px; margin-top: 6px; overflow: hidden; border-radius: 999px; background: var(--muted);}
  #wig .fact .meter i {display: block; height: 100%; border-radius: 999px;}
  #wig .fact .val {margin-top: 2px; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .fact .hint {font-size: 11px; color: var(--muted-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .gl-stage {background: #0f0a0b;}
  #wig .gl-tip, #wig .gl-vpnnote {position: absolute; left: 0; top: 0; pointer-events: none;}
  #wig .gl-tip {z-index: 6; opacity: 0; transition: opacity 0.12s; min-width: 190px; max-width: 260px; padding: 10px 12px; font-size: 12px; user-select: none;}
  #wig .gl-tip.on {opacity: 1;}
  #wig .gl-tip .t1 {font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 8px;}
  #wig .gl-tip .t2 {color: rgba(255, 255, 255, 0.6); margin-top: 3px;}
  #wig .gl-tip .t3 {color: rgba(255, 255, 255, 0.6); margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255, 255, 255, 0.08); font-family: var(--mono); font-size: 11px;}
  #wig .gl-tip .t2 .gl-flag {vertical-align: -3px;}
  #wig .gl-flag, #wig .flag {width: 22px; height: 16px; border-radius: 3px; object-fit: cover; flex: none; background: rgba(255, 255, 255, 0.08); box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.2);}
  #wig .gl-vpnnote {z-index: 7; display: none; align-items: center; gap: 8px; padding: 8px 12px; font-size: 12.5px; white-space: nowrap;}
  #wig .gl-vpnnote.on {display: flex;}
  #wig .gl-vpnnote svg {width: 16px; height: 16px; flex: none;}
  #wig .globe-layout {flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px;}
  #wig .globe-layout .stage {height: 100%;}
  #wig .globe-side {display: flex; flex-direction: column; gap: 16px; min-height: 0;}
  #wig .globe-side .card-header {display: flex; align-items: center; justify-content: space-between; gap: 8px;}
  #wig .mini-stats {display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 0 16px;}
  #wig .mini-stats small {display: block; font-size: 12px; color: var(--muted-foreground);}
  #wig .mini-stats b {font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums;}
  #wig .country-list {flex: 1; min-height: 0; overflow-y: auto; padding: 0 16px;}
  #wig .country {display: flex; align-items: center; gap: 12px; min-height: 48px; border-top: 1px solid var(--border); cursor: pointer;}
  #wig .country:hover .cname, #wig .country.on .cname {color: #ff8a80;}
  #wig .country .cname {font-size: 14px; font-weight: 500;}
  #wig .country .bar {height: 4px; margin-top: 5px; overflow: hidden; border-radius: 2px; background: rgba(229, 53, 42, 0.18);}
  #wig .country .bar b {display: block; height: 100%; background: var(--primary);}
  #wig .fold-btn {width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 8px; background: transparent; color: rgba(255, 255, 255, 0.6);}
  #wig .fold-btn:hover {background: rgba(255, 255, 255, 0.1); color: #fff;}
  #wig .fold-btn svg {transition: transform 0.3s;}
  #wig .fold-btn.up svg {transform: rotate(180deg);}
  #wig .fold {display: grid; grid-template-rows: 1fr; transition: grid-template-rows 0.3s ease-out, opacity 0.3s;}
  #wig .fold.shut {grid-template-rows: 0fr; opacity: 0;}
  #wig .fold > div {min-height: 0; overflow: hidden;}
  #wig .gl-feed {position: absolute; left: 16px; bottom: 16px; z-index: 5; width: 300px; max-width: calc(100% - 32px); padding: 12px 12px 6px;}
  #wig .gl-feed h3 {margin: 0 auto 0 0; font-size: 12px; font-weight: 500; color: rgba(255, 255, 255, 0.6);}
  #wig .gl-feed ul {max-height: 196px; margin: 6px -6px 0; padding: 0 6px; overflow-y: auto; list-style: none;}
  #wig .gl-feed li {display: grid; grid-template-columns: 26px 1fr auto; align-items: center; column-gap: 10px; margin: 0 -6px; padding: 7px 6px; border-top: 1px solid rgba(255, 255, 255, 0.06); font-size: 12.5px; cursor: pointer;}
  #wig .gl-feed li:first-child {border-top: 0;}
  #wig .gl-feed li:hover {background: rgba(255, 255, 255, 0.06);}
  #wig .gl-feed li b {display: block; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .gl-feed li span {font-size: 11.5px; color: rgba(255, 255, 255, 0.6);}
  #wig .gl-feed li time {font: 400 11px var(--mono); color: rgba(255, 255, 255, 0.6); text-align: right;}
  #wig .gl-zoom {position: absolute; right: 16px; bottom: 34px; z-index: 5; display: flex; flex-direction: column; overflow: hidden; transition: right 0.3s;}
  #wig .gl-zoom button {width: 34px; height: 34px; display: grid; place-items: center; border: 0; background: transparent; color: rgba(255, 255, 255, 0.8);}
  #wig .gl-zoom button + button {border-top: 1px solid rgba(255, 255, 255, 0.1);}
  #wig .gl-zoom button:hover {background: rgba(255, 255, 255, 0.1); color: #fff;}
  #wig .gl-dock {position: absolute; top: 16px; right: 16px; bottom: 36px; z-index: 6; width: 416px; transition: opacity 0.3s, transform 0.3s;}
  #wig .gl-dock.hidden {opacity: 0; transform: translateX(24px); pointer-events: none;}
  #wig .joined-tile {padding: 8px 12px; border-radius: 12px; background: rgba(255, 255, 255, 0.06);}
  #wig .joined-tile .k {display: flex; align-items: center; gap: 4px; font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; color: rgba(255, 255, 255, 0.5);}
  #wig .joined-tile .v {display: flex; align-items: center; gap: 8px; margin-top: 2px; font-size: 14px; font-weight: 600;}
  #wig .joined-tile .h {font-size: 11px; color: rgba(255, 255, 255, 0.5);}
  #wig .stat-grid {display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px;}
  #wig .stat-grid .card {gap: 8px;}
  #wig .stat-grid .card-title {font-size: 14px; font-weight: 500; color: var(--muted-foreground);}
  #wig .stat-grid .value {padding: 0 16px; font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums;}
  #wig .chart-box {height: 256px;}
  #wig .event-row {display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--border);}
  #wig .event-row:last-child {padding-bottom: 0; border-bottom: 0;}
  #wig .event-row p {margin: 0;}
  #wig .events {display: flex; flex-direction: column; gap: 12px;}
  #wig .log-row {display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 16px; border-bottom: 1px solid var(--border);}
  #wig .log-row:last-child {border-bottom: 0;}
  #wig .log-row p {margin: 0;}
  #wig .lookup-form {display: flex; align-items: flex-start; gap: 8px; max-width: 768px; position: relative;}
  #wig .combo {position: relative; flex: 1;}
  #wig .combo svg.lead {position: absolute; left: 14px; top: 14px; color: var(--muted-foreground);}
  #wig .combo .input {height: 44px; padding-left: 40px; border-radius: 12px;}
  #wig .suggest {position: absolute; left: 0; right: 0; top: 50px; z-index: 20; padding: 4px; border-radius: 12px; background: var(--popover); box-shadow: 0 0 0 1px var(--ring-soft), 0 16px 40px rgba(0, 0, 0, 0.5);}
  #wig .suggest button {width: 100%; display: flex; align-items: center; gap: 10px; padding: 8px; border: 0; border-radius: 8px; background: transparent; text-align: left;}
  #wig .suggest button:hover {background: var(--accent);}
  #wig .dashed {max-width: 768px; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 56px 24px; border: 1px dashed var(--border); border-radius: 16px; background: rgba(15, 8, 9, 0.4); text-align: center;}
  #wig .dashed p {margin: 0;}
  #wig .icon-circle {width: 48px; height: 48px; display: grid; place-items: center; border-radius: 999px; background: rgba(229, 53, 42, 0.12); color: var(--primary);}
  #wig .avatar {width: 36px; height: 36px; flex: none; display: grid; place-items: center; border-radius: 999px; font-size: 12px; font-weight: 600; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.1); user-select: none;}
  #wig .avatar.banned {box-shadow: 0 0 0 1px rgba(229, 53, 42, 0.7);}
  #wig .avatar.lg {width: 48px; height: 48px; font-size: 14px;}
  #wig .tone0 {background: linear-gradient(135deg, rgba(244, 63, 94, 0.3), rgba(249, 115, 22, 0.2)); color: #ffe4e6;}
  #wig .tone1 {background: linear-gradient(135deg, rgba(239, 68, 68, 0.3), rgba(245, 158, 11, 0.2)); color: #fee2e2;}
  #wig .tone2 {background: linear-gradient(135deg, rgba(217, 70, 239, 0.25), rgba(244, 63, 94, 0.2)); color: #fae8ff;}
  #wig .tone3 {background: linear-gradient(135deg, rgba(249, 115, 22, 0.3), rgba(239, 68, 68, 0.2)); color: #ffedd5;}
  #wig .tone4 {background: linear-gradient(135deg, rgba(236, 72, 153, 0.25), rgba(239, 68, 68, 0.25)); color: #fce7f3;}
  #wig .lu-card {position: relative; max-width: 1024px; padding: 20px; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: rgba(15, 8, 9, 0.8); box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.2);}
  #wig .lu-card.banned {border-color: rgba(229, 53, 42, 0.4);}
  #wig .lu-card.banned::before {content: ""; position: absolute; inset: 0; background: radial-gradient(60% 120% at 0% 0%, rgba(229, 53, 42, 0.14), transparent 70%); pointer-events: none;}
  #wig .lu-head {position: relative; display: flex; align-items: center; gap: 12px;}
  #wig .lu-head h2 {margin: 0; font-size: 18px; font-weight: 600; line-height: 1.25;}
  #wig .lu-tiles {position: relative; display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 20px;}
  #wig .stat-tile {display: flex; align-items: center; gap: 12px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: rgba(7, 4, 5, 0.4);}
  #wig .stat-tile .ic {width: 36px; height: 36px; flex: none; display: grid; place-items: center; border-radius: 10px; background: rgba(229, 53, 42, 0.12); color: var(--primary);}
  #wig .up-label {font-size: 11px; font-weight: 500; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .stat-tile b {display: block; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums;}
  #wig .stat-tile small {display: block; font-size: 12px; color: var(--muted-foreground);}
  #wig .lu-ids {position: relative; margin-top: 20px;}
  #wig .lu-ids h3 {display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 12px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .lu-ids h3 span {padding: 2px 8px; border-radius: 999px; background: var(--muted); font-size: 11px; font-weight: 500; letter-spacing: normal; text-transform: none;}
  #wig .id-grid {display: grid; grid-template-columns: 1fr 1fr; gap: 10px;}
  #wig .id-chip {display: flex; align-items: center; gap: 12px; min-width: 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 12px; background: rgba(7, 4, 5, 0.4); text-align: left;}
  #wig .id-chip:hover {border-color: rgba(229, 53, 42, 0.4); background: rgba(229, 53, 42, 0.05);}
  #wig .id-chip .ic {width: 32px; height: 32px; flex: none; display: grid; place-items: center; border-radius: 10px; background: var(--muted); color: var(--muted-foreground);}
  #wig .id-chip:hover .ic {background: rgba(229, 53, 42, 0.15); color: var(--primary);}
  #wig .id-chip .cur {margin-left: 8px; letter-spacing: normal; text-transform: none; color: var(--emerald-400);}
  #wig .id-chip .val {display: block; font: 400 12px var(--mono); color: rgba(239, 231, 230, 0.9); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .layer {position: absolute; inset: 0; z-index: 40; display: none; background: rgba(0, 0, 0, 0.35); backdrop-filter: blur(2px);}
  #wig .layer.on {display: block; animation: fade 100ms ease;}
  @keyframes fade { from { opacity: 0; }
   to { opacity: 1; }
   }
  #wig .dialog {position: absolute; left: 50%; top: 50%; width: 384px; max-width: calc(100% - 32px); display: grid; gap: 16px; padding: 16px; border-radius: 14px; background: var(--popover); box-shadow: 0 0 0 1px var(--ring-soft); transform: translate(-50%, -50%); animation: zoomIn 100ms ease;}
  @keyframes zoomIn { from { opacity: 0; transform: translate(-50%, -50%) scale(0.95); }
   to { opacity: 1; transform: translate(-50%, -50%); }
   }
  #wig .dialog h2 {margin: 0; font-size: 16px; font-weight: 500; line-height: 1;}
  #wig .dialog .ddesc {margin: 8px 0 0; font-size: 14px; color: var(--muted-foreground);}
  #wig .dialog label.lbl {display: block; margin-bottom: 8px; font-size: 14px; font-weight: 500;}
  #wig .dialog-foot {display: flex; justify-content: flex-end; gap: 8px; margin: 0 -16px -16px; padding: 16px; border-top: 1px solid var(--border); border-radius: 0 0 14px 14px; background: rgba(26, 15, 17, 0.5);}
  #wig .dialog-x {position: absolute; top: 8px; right: 8px;}
  #wig .player-view {position: absolute; left: 50%; top: 50%; width: 880px; max-width: calc(100% - 32px); max-height: calc(100% - 32px); display: flex; flex-direction: column; gap: 14px; padding: 16px; overflow-y: auto; border-radius: 14px; background: var(--popover); box-shadow: 0 0 0 1px var(--ring-soft), 0 24px 60px rgba(0, 0, 0, 0.5); transform: translate(-50%, -50%); animation: zoomIn 120ms ease;}
  #wig .pv-head {padding-right: 36px;}
  #wig .pv-head h2 {display: flex; align-items: center; gap: 8px; margin: 0; font-size: 16px; font-weight: 500;}
  #wig .pv-head .st {padding: 2px 8px; border-radius: 999px; background: var(--muted); font-size: 11px; font-weight: 500; color: var(--muted-foreground);}
  #wig .pv-head p {margin: 6px 0 0; font-size: 14px; color: var(--muted-foreground);}
  #wig .pv-grid {display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 12px; align-items: start;}
  #wig .pv-right {display: flex; flex-direction: column; gap: 12px;}
  #wig .minimap {position: relative; height: 150px; overflow: hidden; border: 1px solid var(--border); border-radius: 12px; background: #0e1a1f;}
  #wig .minimap .tiles {position: absolute; width: 1024px; height: 1024px;}
  #wig .minimap .tiles img {position: absolute; width: 256px; height: 256px;}
  #wig .minimap .me {position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; transform: translate(-50%, -50%);}
  #wig .minimap .me svg {width: 22px; height: 22px; transform: rotate(var(--h)); filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.8));}
  #wig .minimap .me svg path {fill: #fff; stroke: var(--primary); stroke-width: 2.4; stroke-linejoin: round;}
  #wig .minimap .lbl {position: absolute; left: 8px; bottom: 8px; padding: 2px 8px; border-radius: 6px; background: rgba(0, 0, 0, 0.6); font-size: 11px; color: rgba(255, 255, 255, 0.8);}
  #wig .minimap button {position: absolute; right: 8px; bottom: 8px;}
  #wig .ingame {display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 14px; border-top: 1px solid var(--border);}
  #wig .ingame .k {margin-right: 4px; font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .sheet {position: absolute; top: 0; right: 0; bottom: 0; width: 384px; display: flex; flex-direction: column; gap: 16px; border-left: 1px solid var(--border); background: var(--popover); box-shadow: -10px 0 30px rgba(0, 0, 0, 0.35); animation: slideIn 200ms ease;}
  @keyframes slideIn { from { transform: translateX(40px); opacity: 0; }
   to { transform: none; opacity: 1; }
   }
  #wig .sheet-head {padding: 16px 48px 0 16px;}
  #wig .sheet-head h2 {margin: 0; font-size: 16px; font-weight: 500;}
  #wig .sheet-head p {margin: 6px 0 0; font-size: 14px; color: var(--muted-foreground);}
  #wig .sheet-body {flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; padding: 0 16px 16px;}
  #wig .sheet-body > * {flex: none;}
  #wig .sheet-body .k {margin: 0 0 4px; font-size: 12px; color: var(--muted-foreground);}
  #wig .sheet-body p {margin: 0;}
  #wig .receipt {display: flex; flex-direction: column; gap: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 10px; background: rgba(26, 15, 17, 0.3);}
  #wig .receipt .cap {font-size: 12px; font-weight: 500; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .breakall {word-break: break-all;}
  #wig .link {display: inline-flex; align-items: center; gap: 4px; color: var(--primary); text-decoration: none; cursor: pointer; font-size: 14px;}
  #wig .link:hover {text-decoration: underline;}
  #wig .idents {border: 1px solid var(--border);}
  #wig .idents div {display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; font-size: 12px;}
  #wig .idents div:nth-child(even) {background: rgba(26, 15, 17, 0.4);}
  #wig .idents span.v {font-family: var(--mono); color: var(--muted-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;}
  #wig .sheet-foot {margin-top: auto; padding: 16px;}
  #wig .popover {position: absolute; z-index: 45; width: 360px; display: flex; flex-direction: column; gap: 12px; padding: 12px; border-radius: 12px; background: var(--popover); box-shadow: 0 0 0 1px var(--ring-soft), 0 16px 40px rgba(0, 0, 0, 0.55); animation: fade 100ms ease;}
  #wig .popover h4 {margin: 0; font-size: 14px; font-weight: 500;}
  #wig .pop-grid {display: grid; grid-template-columns: repeat(3, 1fr); overflow: hidden; border: 1px solid var(--border); border-radius: 10px;}
  #wig .pop-grid > div {padding: 8px; border-right: 1px solid var(--border);}
  #wig .pop-grid > div:last-child {border-right: 0;}
  #wig .sec-label {font-size: 11px; font-weight: 500; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .pop-val {display: inline-flex; align-items: center; justify-content: center; min-width: 32px; margin-top: 4px; padding: 4px 8px; border: 1px solid var(--border); border-radius: 8px; font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums;}
  #wig .pop-box {padding: 8px; border: 1px solid var(--border); border-radius: 10px; font-size: 12px; color: var(--muted-foreground);}
  #wig .toasts {position: absolute; right: 216px; bottom: 132px; z-index: 60; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; pointer-events: none;}
  #wig .toast {display: flex; align-items: center; gap: 8px; min-width: 300px; padding: 14px 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--popover); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35); font-size: 13px; font-weight: 500; animation: toastIn 200ms ease;}
  #wig .toast svg {color: var(--emerald-400);}
  #wig .toast.err svg {color: var(--primary);}
  #wig .toast.out {animation: toastOut 180ms ease forwards;}
  @keyframes toastIn { from { opacity: 0; transform: translateY(8px); }
   to { opacity: 1; transform: none; }
   }
  @keyframes toastOut { to { opacity: 0; transform: translateY(6px); }
   }
  #wig .spec {position: absolute; left: 50%; bottom: 48px; z-index: 30; display: none; align-items: center; gap: 20px; padding: 12px 12px 12px 14px; transform: translateX(-50%); border-radius: 14px; background: var(--popover); box-shadow: 0 0 0 1px var(--ring-soft), 0 20px 50px rgba(0, 0, 0, 0.45); white-space: nowrap;}
  #wig .spec.on {display: flex; animation: fade 160ms ease;}
  #wig .spec .who small {display: block; font-size: 12px; color: var(--muted-foreground);}
  #wig .spec .who b {font-size: 15px; font-weight: 600;}
  #wig .spec .stat small {display: block; font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted-foreground);}
  #wig .spec .stat b {font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums;}
  #wig .spec .stat .progress {width: 120px; margin-top: 6px; flex: none;}
  #wig .spec .vr {width: 1px; align-self: stretch; background: var(--border);}
  #wig .spec .key {color: var(--muted-foreground); font-size: 12px; font-weight: 400;}
  #wig ::-webkit-scrollbar {width: 10px; height: 10px;}
  #wig ::-webkit-scrollbar-track {background: #12090b; border-left: 1px solid #1d1012;}
  #wig ::-webkit-scrollbar-thumb {min-height: 44px; border: 2px solid #12090b; border-radius: 999px; background: var(--primary);}
  #wig ::-webkit-scrollbar-thumb:hover {background: var(--primary-hi);}
  #wig {position: fixed; left: 0; top: 0; width: 1920px; height: 1080px; transform-origin: 0 0; pointer-events: none; z-index: 2147482990; font: 400 14px/1.45 var(--font); color: var(--foreground); -webkit-font-smoothing: antialiased; -webkit-user-select: none; user-select: none;}
  #wig .win, #wig .toast {pointer-events: auto;}
  #wig input, #wig textarea, #wig .copyable {-webkit-user-select: text; user-select: text;}
  #wig .copyable {cursor: text;}
  #wig img {-webkit-user-drag: none;}
  #wig .spec, #wig .toasts {pointer-events: none;}
  #wig .shot img {position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;}
  #wig .shot-empty {position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--muted-foreground);}
  #wig .sv-video {position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000;}
  #wig .sv-state {position: absolute; inset: 0; z-index: 5; display: none; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; padding: 0 16px; text-align: center; font-size: 12px; color: var(--muted-foreground); background: rgba(0, 0, 0, 0.55);}
  #wig .sv-state.on {display: flex;}
  #wig .c-emerald {color: var(--emerald-400);}
  #wig .c-orange {color: var(--orange-400);}
  #wig .fs14 {font-size: 14px;}
  #wig .fw5 {font-weight: 500;}
  #wig .fw6 {font-weight: 600;}
  #wig .m0 {margin: 0;}
  #wig .mb6 {margin: 0 0 6px;}
  #wig .mt6 {margin-top: 6px;}
  #wig .pad8 {padding: 8px;}
  #wig .pad16 {padding: 16px 0;}
  #wig .center {text-align: center;}
  #wig .block {display: block;}
  #wig .fg {color: var(--foreground);}
  #wig .o7 {opacity: 0.7;}
  #wig .minw0 {min-width: 0;}
  #wig .maxw256 {max-width: 256px;}
  #wig .maxw448 {max-width: 448px;}
  #wig .nomax {max-width: none;}
  #wig .contents {display: contents;}
  #wig .head-actions, #wig .bar-right {display: flex; align-items: center; gap: 8px;}
  #wig .row-between {display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;}
  #wig .hpcell {display: flex; align-items: center; gap: 8px; width: 120px;}
  #wig .hpcell .progress {flex: none; width: 80px;}
  #wig .hprow {display: flex; align-items: center; gap: 8px;}
  #wig .hprow .xs {width: 28px; text-align: right;}
  #wig .col8 {display: flex; flex-direction: column; gap: 8px;}
  #wig .dock.fill {height: 100%;}
  #wig .sheet-x {position: absolute; top: 12px; right: 12px;}
  #wig .grow-card {flex: 1; min-height: 0; padding-bottom: 4px;}
  #wig .feed-head {display: flex; align-items: center; gap: 10px;}
  #wig .gl-feed.folded {padding-bottom: 12px;}
  #wig .feed-empty {cursor: default; color: rgba(255, 255, 255, 0.6);}
  #wig .gl-zoom.shifted {right: 444px;}
  #wig .gl-canvas {position: absolute; left: 0; top: 0; cursor: grab; touch-action: none;}
  #wig .gl-canvas:active {cursor: grabbing;}
  #wig .lu-list {max-width: 1024px; display: flex; flex-direction: column; gap: 16px;}
  #wig .lu-note {position: relative; display: flex; align-items: flex-start; gap: 8px; margin-top: 16px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 12px; background: rgba(7, 4, 5, 0.4); font-size: 13px;}
  #wig .lu-bans {display: flex; flex-wrap: wrap; gap: 6px;}
  #wig .banned-badge {background: rgba(229, 53, 42, 0.15);}
  #wig .pop-top {display: flex; justify-content: space-between; gap: 8px;}
  #wig .pop-val.small {font-size: 15px;}
  #wig .keyhint {font-size: 12px; color: var(--muted-foreground);}
  #wig .keyhint b {color: var(--foreground); font-weight: 600;}
  #wig .copy-area {position: fixed; left: -9999px; top: 0; opacity: 0;}
  #wig .suggest {display: none;}
  #wig .chart-box {width: 100%;}
  `;

  const ICONS = {
    dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    screen: '<path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m17 8 5-5"/><path d="M17 3h5v5"/>',
    map: '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    list: '<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>',
    car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
    crosshair: '<circle cx="12" cy="12" r="10"/><line x1="22" x2="18" y1="12" y2="12"/><line x1="6" x2="2" y1="12" y2="12"/><line x1="12" x2="12" y1="6" y2="2"/><line x1="12" x2="12" y1="22" y2="18"/>',
    shieldBan: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m4.243 5.21 14.39 12.472"/>',
    door: '<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    wifi: '<path d="M12 20h.01"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M5 12.859a10 10 0 0 1 14 0"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/>',
    pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    rotate: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    videoOff: '<path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    chevDown: '<path d="m6 9 6 6 6-6"/>',
    loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    userSearch: '<circle cx="10" cy="7" r="4"/><path d="M10.3 15H7a4 4 0 0 0-4 4v2"/><circle cx="17" cy="17" r="3"/><path d="m21 21-1.9-1.9"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    calendarPlus: '<path d="M8 2v4"/><path d="M16 2v4"/><path d="M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8"/><path d="M3 10h18"/><path d="M16 19h6"/><path d="M19 16v6"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    gamepad: '<line x1="6" x2="10" y1="12" y2="12"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="15" x2="15.01" y1="13" y2="13"/><line x1="18" x2="18.01" y1="11" y2="11"/><rect width="20" height="12" x="2" y="6" rx="2"/>',
    message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    idCard: '<path d="M16 10h2"/><path d="M16 14h2"/><path d="M6.17 15a3 3 0 0 1 5.66 0"/><circle cx="9" cy="11" r="2"/><rect x="2" y="5" width="20" height="14" rx="2"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
    fingerprint: '<path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/>',
    shieldAlert: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    bring: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/>',
    freeze: '<path d="M2 12h20"/><path d="M12 2v20"/><path d="m20 16-4-4 4-4"/><path d="m4 8 4 4-4 4"/><path d="m16 4-4 4-4-4"/><path d="m8 20 4-4 4 4"/>',
    chevL: '<path d="m15 18-6-6 6-6"/>',
    chevR: '<path d="m9 18 6-6-6-6"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    note: '<path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z"/><path d="M15 3v6h6"/>',
  };
  const BLIP = '<svg viewBox="0 0 24 24"><path d="M12 2 20 21 12 16.5 4 21Z"/></svg>';

  const esc = (text) => String(text == null ? '' : text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = (value) => esc(value);
  const icon = (name, cls = '', style = '') => `<svg class="i ${cls}" viewBox="0 0 24 24"${style ? ` data-css="${css(style)}"` : ''}>${ICONS[name] || ''}</svg>`;
  // innerHTML never carries a style attribute (blocked by the page CSP); data-css is applied through CSSOM.
  function applyCss(rootEl) {
    if (!rootEl) return;
    const nodes = rootEl.querySelectorAll('[data-css]');
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      el.style.cssText += ';' + el.getAttribute('data-css');
      el.removeAttribute('data-css');
    }
  }
  function setHtml(el, markup) {
    if (!el) return;
    el.innerHTML = markup;
    applyCss(el);
  }
  const initials = (name) => {
    const letters = String(name || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
    if (!letters.length) return '?';
    if (letters.length === 1) return letters[0].slice(0, 2).toUpperCase();
    return (letters[0][0] + letters[1][0]).toUpperCase();
  };
  const tone = (name) => { let h = 0; for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `tone${h % 5}`; };
  const avatar = (name, cls = '', banned = false) => `<span class="avatar ${tone(name)} ${cls} ${banned ? 'banned' : ''}">${esc(initials(name))}</span>`;
  const fmtDate = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '–';
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const fmtRelative = (value) => {
    const ms = typeof value === 'number' ? value : new Date(value).getTime();
    if (!Number.isFinite(ms)) return '–';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    const ago = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
    if (s < 3600) return ago(Math.floor(s / 60), 'minute');
    if (s < 86400) return ago(Math.floor(s / 3600), 'hour');
    return ago(Math.floor(s / 86400), 'day');
  };
  const playtime = (m) => {
    const minutes = Math.max(0, Math.floor(Number(m) || 0));
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

  /* ---------- model names and countries (generated data) ---------- */
  let weaponNames = null;
  let vehicleNames = null;
  function modelMap(text) {
    const map = new Map();
    for (const entry of text.split('|')) {
      const at = entry.indexOf(':');
      if (at > 0) map.set(parseInt(entry.slice(0, at), 36), entry.slice(at + 1));
    }
    return map;
  }
  const unsignedHash = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n !== 0 ? n >>> 0 : null;
  };
  function weaponName(hash) {
    const key = unsignedHash(hash);
    if (key === null || key === 2725352035) return null;
    weaponNames = weaponNames || modelMap(WIG_WEAPONS);
    return weaponNames.get(key) || `0x${key.toString(16).toUpperCase().padStart(8, '0')}`;
  }
  function vehicleName(hash) {
    const key = unsignedHash(hash);
    if (key === null) return 'Vehicle';
    vehicleNames = vehicleNames || modelMap(WIG_VEHICLES);
    return vehicleNames.get(key) || `0x${key.toString(16).toUpperCase().padStart(8, '0')}`;
  }
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let countryList = null;
  let countryNames = null;
  function decodeRing(text) {
    const values = [];
    let value = 0;
    let shift = 1;
    for (let i = 0; i < text.length; i += 1) {
      const digit = ALPHABET.indexOf(text[i]);
      value += (digit & 31) * shift;
      if (digit & 32) {
        shift *= 32;
      } else {
        values.push(value % 2 ? -(value + 1) / 2 : value / 2);
        value = 0;
        shift = 1;
      }
    }
    const ring = [];
    let lon = 0;
    let lat = 0;
    for (let i = 0; i + 1 < values.length; i += 2) {
      lon += values[i];
      lat += values[i + 1];
      ring.push([lon / 10, lat / 10]);
    }
    return ring;
  }
  function countries() {
    if (countryList) return countryList;
    countryList = [];
    countryNames = new Map();
    for (const feature of WIG_COUNTRIES.split('~')) {
      const [iso, name, rings] = feature.split('|');
      if (!iso) continue;
      countryNames.set(iso, name);
      countryList.push({ iso, name, rings: (rings || '').split(';').filter(Boolean).map(decodeRing) });
    }
    return countryList;
  }
  const countryName = (code) => { countries(); return countryNames.get(code) || code; };
  const flag = (code) => `<img class="flag" src="${ASSET_BASE}/globe/flags/${esc(String(code).toLowerCase())}.svg" alt="${esc(code)}">`;

  /* ---------- state ---------- */
  const state = {
    token: null,
    open: false,
    built: false,
    admin: { name: 'Admin', bans: false, reasons: false },
    server: { name: 'FiveM Server', version: '', maxPlayers: 0, self: 0 },
    view: 'players',
    playersTab: 'live',
    viewMode: 'cards',
    historyQuery: '',
    watch: [],
    msQuery: '',
    banQuery: '',
    luQuery: '',
    luTarget: null,
    logTab: 'all',
    dialog: null,
    spectating: null,
    players: [],
    rosterParts: null,
    data: { stats: null, logs: {}, bans: null, history: null, globe: null, lookup: null },
    fetchedAt: {},
  };
  const SHOTS = new Map();
  const pendingQueries = new Map();
  const pendingActions = new Map();
  let requestId = 0;
  let root = null;
  const $ = (sel, scope) => (scope || root).querySelector(sel);
  const findPlayer = (id) => state.players.find((p) => p.id === Number(id)) || null;

  function post(op, data) {
    if (!state.token) return Promise.resolve(false);
    return fetch(`https://${RESOURCE}/ingame_request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(Object.assign({ token: state.token, op }, data || {})),
    }).then((r) => r.json()).then((body) => body && body.success === true).catch(() => false);
  }

  function query(kind, params) {
    requestId += 1;
    pendingQueries.set(requestId, { kind, params: params || {} });
    post('query', Object.assign({ id: requestId, kind }, params || {}));
    state.fetchedAt[kind] = Date.now();
    return requestId;
  }

  function act(action, p, extra) {
    requestId += 1;
    pendingActions.set(requestId, { action, name: p ? p.name : '', target: p ? p.id : null });
    const body = Object.assign({ id: requestId, action }, extra || {});
    if (p) Object.assign(body, { target: p.id, license: p.license, epoch: p.epoch });
    post('action', body);
  }

  // With the menu closed only messages about access and spectating still show (force).
  function toast(text, error = false, force = false) {
    if (!state.open && !force) return;
    const box = $('.toasts');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `toast ${error ? 'err' : ''}`;
    setHtml(el, `${icon(error ? 'shieldAlert' : 'check')}<span>${esc(text)}</span>`);
    box.append(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 180); }, 3200);
  }

  function copyText(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.className = 'copy-area';
      root.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      return true;
    } catch (error) {
      return false;
    }
  }

  const STATUS_LABEL = { ON_FOOT: 'On foot', IN_VEHICLE: 'In vehicle', SWIMMING: 'Swimming', DEAD: 'Dead' };
  const STATUS_BADGE = { ON_FOOT: 'b-muted', IN_VEHICLE: 'b-sky', SWIMMING: 'b-sky', DEAD: 'b-red' };
  const STATUS_COLOR = { ON_FOOT: '#f3f6fb', IN_VEHICLE: '#38bdf8', SWIMMING: '#2dd4bf', DEAD: '#ff3b3b' };
  const statusOf = (p) => (STATUS_LABEL[p.status] ? p.status : 'ON_FOOT');
  const statusBadge = (p) => `<span class="badge ${STATUS_BADGE[statusOf(p)]}">${STATUS_LABEL[statusOf(p)]}</span>`;
  const SEVERITY = { info: 'b-sky', warning: 'b-amber', detection: 'b-primary', critical: 'b-red' };
  const severityBadge = (s) => `<span class="badge cap ${SEVERITY[s] || 'b-muted'}">${esc(s)}</span>`;

  function mapRosterEntry(entry) {
    const vehicle = entry.v && typeof entry.v === 'object'
      ? { name: vehicleName(entry.v.m), speed: num(entry.v.sp), health: Math.round(num(entry.v.h)) }
      : null;
    return {
      id: num(entry.id),
      name: String(entry.n || `#${entry.id}`),
      license: String(entry.l || ''),
      epoch: num(entry.e),
      status: STATUS_LABEL[entry.s] ? entry.s : 'ON_FOOT',
      health: clamp(Math.round(num(entry.h)), 0, 100),
      armor: clamp(Math.round(num(entry.a)), 0, 100),
      ping: Math.round(num(entry.p)),
      fps: entry.f === undefined || entry.f === null ? null : Math.round(num(entry.f)),
      speed: num(entry.sp),
      weapon: weaponName(entry.w),
      weaponHash: entry.w,
      ammo: entry.am === undefined || entry.am === null ? null : Math.round(num(entry.am)),
      vehicle,
      x: num(entry.x), y: num(entry.y), z: num(entry.z),
      heading: num(entry.hd),
      frozen: entry.fr === true,
      onlineMs: entry.t === undefined || entry.t === null ? null : num(entry.t),
    };
  }

  /* ---------- shared components ---------- */
  function playerFacts(p) {
    const kmh = `${Math.round((p.vehicle ? p.vehicle.speed : p.speed) * 3.6)} km/h`;
    const meter = (ic, label, value, color) => `
      <div class="fact"><div class="lbl"><span>${icon(ic, 'xs')} ${label}</span><b>${Math.round(value)}</b></div>
      <div class="meter"><i data-css="width:${clamp(value, 0, 100)}%;background:${color}"></i></div></div>`;
    const fact = (ic, label, value, hint) => `
      <div class="fact"><div class="lbl"><span>${icon(ic, 'xs')} ${label}</span></div><div class="val">${esc(value)}</div>${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
    return `<div class="facts">
      ${meter('heart', 'Health', p.health, 'var(--primary)')}
      ${meter('shield', 'Armor', p.armor, 'var(--chart-3)')}
      ${fact('wifi', 'Ping', `${p.ping} ms`, p.fps !== null ? `${p.fps} FPS` : '')}
      ${fact('car', p.vehicle ? 'Vehicle' : 'Speed', p.vehicle ? p.vehicle.name : kmh, p.vehicle ? `${kmh}, ${p.vehicle.health} HP` : '')}
      ${fact('crosshair', 'Weapon', p.weapon || '–', p.weapon && p.ammo !== null ? `${p.ammo} rounds` : '')}
      ${fact('clock', 'Online', p.onlineMs !== null ? playtime(p.onlineMs / 60000) : '–', `ID ${p.id}`)}
    </div>`;
  }

  // The video element is filled by the stream manager (attachVideos) after every render.
  function streamViewer(p, large = false) {
    return `
      <div class="card sv" data-sv="${p.id}">
        <div class="sv-media ${large ? 'large' : ''}">
          <video class="sv-video" data-video="${p.id}" autoplay muted playsinline></video>
          <div class="sv-state" data-sv-state="${p.id}">${icon('loader', 'spin')} Connecting</div>
          <div class="sv-metrics glassy" data-sv-metrics="${p.id}">${metricsHtml(p)}</div>
          <div class="sv-tr"><button class="sv-q glassy" data-stats="${p.id}" title="Player stats">?</button><span class="badge live-badge">LIVE</span></div>
          <div class="sv-actions glassy">
            ${state.admin.bans ? `<button class="btn ghost icon-sm sv-ban" data-ban-player="${p.id}" title="Ban ${esc(p.name)}">${icon('shieldBan')}</button><span class="divider"></span>` : ''}
            <button class="btn ghost icon-sm sv-kick" data-kick-player="${p.id}" title="Kick ${esc(p.name)}">${icon('door')}</button>
          </div>
          <span class="sv-name glassy">${esc(p.name)}</span>
        </div>
      </div>`;
  }
  const metricsHtml = (p) => `<span class="c-emerald">FPS ${p.fps !== null ? p.fps : '–'}</span><span class="sep"></span><span class="c-orange">Ping ${p.ping} ms</span>`;

  function playerDock(p, opts) {
    return `
      <div class="glass dock ${opts.fill ? 'fill' : ''}">
        <div class="dock-head">
          <button class="btn ghost xs" data-dock-back="${opts.backKey}">${icon('arrowLeft', 'xs')} ${esc(opts.backLabel)}</button>
          <p>${esc(p.name)}</p>
          <span class="status-tag" data-css="color:${STATUS_COLOR[statusOf(p)]}">${STATUS_LABEL[statusOf(p)]}</span>
        </div>
        <div class="dock-body">
          <div class="col8">
            ${streamViewer(p)}
            <div class="pair">
              <button class="btn outline sm" data-spectate="${p.id}">${icon('eye', 'sm')} Spectate in game</button>
              <button class="btn outline sm" data-open-player="${p.id}">Open</button>
            </div>
          </div>
          ${opts.extra || ''}
          <div data-dock-facts="${p.id}">${playerFacts(p)}</div>
        </div>
      </div>`;
  }

  /* ---------- views ---------- */
  const NAV = [
    ['overview', 'Overview', 'dashboard'], ['players', 'Players', 'users'], ['multistream', 'Multistream', 'screen'], ['map', 'Map', 'map'],
    ['globe', 'Globe', 'globe'], ['bans', 'Bans', 'ban'], ['lookup', 'Lookup', 'search'], ['logs', 'Logs', 'file'],
  ];
  const VIEWS = {};
  const visible = (key) => state.open && state.view === key;

  function shell(key, title, desc, fill = false) {
    const section = document.createElement('section');
    section.className = `view ${fill ? 'fill' : ''}`;
    section.dataset.view = key;
    setHtml(section, `<div class="page"><div class="page-head"><div><h1 class="page-title">${esc(title)}</h1><p class="desc" data-desc="${key}">${esc(desc)}</p></div><div class="head-actions" data-actions="${key}"></div></div><div class="contents" data-body="${key}"></div></div>`);
    $('.views').append(section);
  }
  const body = (key) => $(`[data-body="${key}"]`);
  const descOf = (key) => $(`[data-desc="${key}"]`);

  /* ---------- overview ---------- */
  VIEWS.overview = {
    init() { shell('overview', 'Overview', 'Live numbers and the latest events on this server'); },
    load() { query('stats'); query('logs', { severity: 'all' }); },
    render() {
      const stats = state.data.stats;
      const activity = stats && Array.isArray(stats.activity) ? stats.activity : [];
      const w = 1000; const h = 220;
      let chart = '<p class="empty-row">No activity recorded yet.</p>';
      if (activity.length > 1) {
        const max = Math.max(...activity.map((d) => num(d.players))) + 2;
        const pts = activity.map((d, i) => [i / (activity.length - 1) * w, h - 24 - (num(d.players) / max) * (h - 40)]);
        const path = pts.map((pt, i) => `${i ? 'L' : 'M'}${pt[0].toFixed(1)} ${pt[1].toFixed(1)}`).join(' ');
        const tickIdx = [0, Math.floor(activity.length / 4), Math.floor(activity.length / 2), Math.floor(activity.length * 3 / 4), activity.length - 1];
        const ticks = tickIdx.map((i) => `<text x="${pts[i][0]}" y="${h - 4}" text-anchor="${i === 0 ? 'start' : i === activity.length - 1 ? 'end' : 'middle'}" fill="#a79a9b" font-size="12">${esc(String(activity[i].day).slice(5).split('-').reverse().join('.'))}</text>`).join('');
        const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="${w}" y1="${(h - 24) * f}" y2="${(h - 24) * f}" stroke="#2b1a1d"/>`).join('');
        chart = `<svg class="chart-box" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${grid}<path d="${path} L${w} ${h - 24} L0 ${h - 24} Z" fill="#ea3b2e" fill-opacity="0.2"/><path d="${path}" fill="none" stroke="#ea3b2e" stroke-width="1.5" vector-effect="non-scaling-stroke"/>${ticks}</svg>`;
      }
      const logs = (state.data.logs.all || []).slice(0, 8);
      const value = (v) => (v === null || v === undefined ? '–' : v);
      setHtml(body('overview'), `
        <div class="stat-grid">
          <div class="card"><div class="card-header"><div class="card-title">Players online</div></div><div class="value">${state.players.length}${state.server.maxPlayers ? ` / ${state.server.maxPlayers}` : ''}</div></div>
          <div class="card"><div class="card-header"><div class="card-title">Players ever seen</div></div><div class="value">${value(stats && stats.knownPlayers)}</div></div>
          <div class="card"><div class="card-header"><div class="card-title">Active bans</div></div><div class="value">${value(stats && stats.activeBans)}</div></div>
          <div class="card"><div class="card-header"><div class="card-title">Joins today</div></div><div class="value">${value(stats && stats.joins24h)}</div></div>
        </div>
        <div class="card">
          <div class="card-header"><div class="card-title">Player activity (30 days)</div></div>
          <div class="card-content">${chart}</div>
        </div>
        <div class="card">
          <div class="card-header"><div class="card-title">Latest events</div></div>
          <div class="card-content events">${logs.length ? logs.map((log) => `
            <div class="event-row"><div class="trunc"><p class="trunc fs14">${esc(log.message)}</p><p class="xs muted">${log.playerName ? `${esc(log.playerName)}, ` : ''}${fmtRelative(log.at)}</p></div>${severityBadge(log.severity)}</div>`).join('') : '<p class="xs muted">No events yet.</p>'}
          </div>
        </div>`);
    },
  };

  /* ---------- players ---------- */
  VIEWS.players = {
    init() { shell('players', 'Players', ''); },
    load() { if (state.playersTab === 'history') query('history', { query: state.historyQuery.trim() || undefined }); },
    render() {
      const stats = state.data.stats;
      descOf('players').textContent = stats ? `${stats.knownPlayers} known players` : `${state.players.length} online`;
      const live = state.playersTab === 'live';
      const target = body('players');
      if (!live) {
        if (!$('[data-history]', target)) {
          setHtml(target, `<div class="tabs"><button data-ptab="live">Live (${state.players.length})</button><button class="on" data-ptab="history">History</button></div>
            <div class="search-wrap">${icon('search')}<input class="input" data-history-search placeholder="Name, Steam/Discord/license…" value="${esc(state.historyQuery)}"></div>
            <div data-history></div>`);
          const input = $('[data-history-search]', target);
          let timer = null;
          input.addEventListener('input', (e) => {
            state.historyQuery = e.target.value;
            clearTimeout(timer);
            timer = setTimeout(() => query('history', { query: state.historyQuery.trim() || undefined }), 350);
          });
        }
        const rows = state.data.history || [];
        setHtml($('[data-history]', target), `<div class="bordered"><table class="tbl"><thead><tr><th>Name</th><th>License</th><th>Playtime</th><th>First joined</th><th>Last joined</th><th>Status</th></tr></thead><tbody>${rows.map((r) => `
          <tr class="click" data-lookup-license="${esc(r.license)}" data-lookup-name="${esc(r.name)}"><td class="fw5">${esc(r.name)}</td><td class="mono xs muted">${esc(r.license.slice(0, 18))}…</td><td>${playtime(r.playTimeMinutes)}</td><td class="muted">${fmtDate(r.firstJoin)}</td><td class="muted">${fmtRelative(r.lastJoin)}</td>
          <td>${r.banned ? '<span class="badge b-primary">Banned</span>' : '<span class="badge b-emerald">Active</span>'}</td></tr>`).join('')}</tbody></table>
          ${rows.length ? '' : `<p class="empty-row">${state.data.history ? 'No players found.' : 'Loading…'}</p>`}</div>`);
        return;
      }
      const players = state.players;
      let html = `<div class="tabs"><button class="on" data-ptab="live">Live (${players.length})</button><button data-ptab="history">History</button></div>
        <div class="row-between">
          <p class="xs muted m0">A screenshot of every player is taken every 10 seconds while this page is open.</p>
          <div class="view-toggle"><button class="${state.viewMode === 'cards' ? 'on' : ''}" data-vmode="cards">${icon('grid', 'sm')} Cards</button><button class="${state.viewMode === 'list' ? 'on' : ''}" data-vmode="list">${icon('list', 'sm')} List</button></div>
        </div>`;
      if (!players.length) {
        html += '<p class="empty-row">No players online.</p>';
      } else if (state.viewMode === 'cards') {
        html += `<div class="grid-cards">${players.map((p) => {
          const shot = SHOTS.get(p.id);
          return `
          <div class="card p0 lp" data-card="${p.id}">
            <button class="shot" data-open-player="${p.id}" data-shot="${p.id}">
              ${shot ? `<img src="${shot.url}" alt="">` : `<span class="shot-empty">${icon('videoOff')}</span>`}
              <span class="pill tl"><span class="fps">FPS ${p.fps !== null ? p.fps : '–'}</span><span class="sep"></span><span class="ping">Ping ${p.ping} ms</span></span>
              <span class="tr">${statusBadge(p)}</span>
              <span class="pill bl">${esc(p.name)}</span>
            </button>
            <div class="lp-foot">
              <div class="meta" data-open-player="${p.id}">
                <span class="hp"><span class="progress"><b data-css="width:${p.health}%"></b></span><span>${p.health}</span></span>
                <span class="what">${icon(p.vehicle ? 'car' : 'crosshair', 'sm')}<span class="trunc">${esc(p.vehicle ? p.vehicle.name : (p.weapon || 'Unarmed'))}</span></span>
              </div>
              ${state.admin.bans ? `<button class="btn ghost icon-sm t-destructive" data-ban-player="${p.id}" title="Ban ${esc(p.name)}">${icon('ban')}</button>` : ''}
            </div>
          </div>`;
        }).join('')}</div>`;
      } else {
        html += `<div class="bordered"><table class="tbl"><thead><tr><th>ID</th><th>Name</th><th>Status</th><th>Health</th><th>Speed</th><th>Weapon</th><th>Ammo</th><th>Vehicle</th><th>Ping</th><th>Position</th><th class="right">Action</th></tr></thead><tbody>${players.map((p) => `
          <tr class="click" data-open-player="${p.id}">
            <td class="muted num">${p.id}</td>
            <td class="fw5">${esc(p.name)}</td>
            <td>${statusBadge(p)}</td>
            <td><div class="hpcell"><span class="progress thin"><b data-css="width:${p.health}%"></b></span><span class="xs muted num">${p.health}</span></div></td>
            <td class="muted num">${p.speed.toFixed(1)} m/s</td>
            <td class="muted">${p.weapon ? esc(p.weapon) : '—'}</td>
            <td class="muted num">${p.weapon && p.ammo !== null ? p.ammo : '—'}</td>
            <td class="muted">${p.vehicle ? `<div class="stack xs"><span>${esc(p.vehicle.name)}</span><span class="o7">${p.vehicle.speed.toFixed(1)} m/s, ${p.vehicle.health} HP</span></div>` : '—'}</td>
            <td class="muted num">${p.ping} ms</td>
            <td class="mono xs muted">${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}</td>
            <td class="right">${state.admin.bans ? `<button class="btn ghost icon-sm t-destructive" data-ban-player="${p.id}">${icon('ban')}</button>` : ''}</td>
          </tr>`).join('')}</tbody></table></div>`;
      }
      setHtml(target, html);
    },
    visibleCardIds() {
      const view = $('[data-view="players"]');
      if (!view) return [];
      const box = view.getBoundingClientRect();
      const ids = [];
      view.querySelectorAll('[data-card]').forEach((card) => {
        const r = card.getBoundingClientRect();
        if (r.bottom >= box.top && r.top <= box.bottom && ids.length < 12) ids.push(Number(card.dataset.card));
      });
      return ids;
    },
  };

  /* ---------- player view dialog ---------- */
  const MAP_SCALE = (0.0207 + 0.0205) / 2;
  const MAP_EXT = { minX: -117.3 / MAP_SCALE, minY: (172.8 - 256) / MAP_SCALE, size: 256 / MAP_SCALE };
  const MAP_WORLD = 4096;
  const MAP_STYLES = [['satelite', 'Satellite', 'jpg'], ['atlas', 'Atlas', 'jpg'], ['grid', 'Grid', 'png']];
  const toWorld = (x, y) => [(x - MAP_EXT.minX) / MAP_EXT.size * MAP_WORLD, (1 - (y - MAP_EXT.minY) / MAP_EXT.size) * MAP_WORLD];
  const tileUrl = (style, x, y) => {
    const ext = (MAP_STYLES.find((s) => s[0] === style) || MAP_STYLES[0])[2];
    return `${ASSET_BASE}/map-tiles/${style}/4/${x}/${y}.${ext}`;
  };

  function miniMap(p) {
    const [wx, wy] = toWorld(p.x, p.y);
    const tx = Math.floor(wx / 256);
    const ty = Math.floor(wy / 256);
    let tiles = '';
    for (let dx = -2; dx <= 1; dx += 1) {
      for (let dy = -2; dy <= 1; dy += 1) {
        const x = tx + dx;
        const y = ty + dy;
        if (x < 0 || y < 0 || x > 15 || y > 15) continue;
        tiles += `<img src="${tileUrl('satelite', x, y)}" data-css="left:${(dx + 2) * 256}px;top:${(dy + 2) * 256}px" alt="">`;
      }
    }
    const offX = wx - (tx - 2) * 256;
    const offY = wy - (ty - 2) * 256;
    return `<div class="minimap"><div class="tiles" data-css="left:calc(50% - ${offX.toFixed(0)}px);top:calc(50% - ${offY.toFixed(0)}px)">${tiles}</div>
      <span class="me" data-css="--h:${-p.heading}deg">${BLIP}</span><span class="lbl mono">${p.x.toFixed(0)}, ${p.y.toFixed(0)}</span>
      <button class="btn outline xs" data-map-show="${p.id}">${icon('map', 'xs')} Open map</button></div>`;
  }

  function openPlayerView(id) {
    const p = findPlayer(id);
    if (!p) return;
    closeOverlay();
    state.dialog = { kind: 'player', id: p.id };
    const self = p.id === state.server.self;
    setHtml($('.layer'), `
      <div class="player-view">
        <button class="btn ghost icon-sm dialog-x" data-close-dialog="1">${icon('x')}</button>
        <div class="pv-head"><h2>${esc(p.name)}<span class="st" data-pv-status>${STATUS_LABEL[statusOf(p)]}</span></h2><p>Live view and position, server ID ${p.id}</p></div>
        <div class="pv-grid">
          <div>${streamViewer(p)}</div>
          <div class="pv-right"><div data-pv-facts>${playerFacts(p)}</div><div data-pv-map>${miniMap(p)}</div></div>
        </div>
        <div class="ingame"><span class="k">In game</span>
          ${self ? '' : `<button class="btn outline sm" data-spectate="${p.id}">${icon('eye', 'sm')} Spectate</button>`}
          ${self ? '' : `<button class="btn outline sm" data-goto="${p.id}">${icon('pin', 'sm')} Go to</button>`}
          ${self ? '' : `<button class="btn outline sm" data-bring="${p.id}">${icon('bring', 'sm')} Bring</button>`}
          <button class="btn outline sm" data-freeze="${p.id}" data-pv-freeze>${icon('freeze', 'sm')} ${p.frozen ? 'Unfreeze' : 'Freeze'}</button>
          <button class="btn outline sm" data-heal="${p.id}" data-pv-heal>${icon('heart', 'sm')} ${p.status === 'DEAD' ? 'Revive' : 'Heal'}</button>
        </div>
      </div>`);
    $('.layer').classList.add('on');
    syncStreams();
  }

  function refreshPlayerView() {
    if (!state.dialog || state.dialog.kind !== 'player') return;
    const p = findPlayer(state.dialog.id);
    if (!p) { closeOverlay(); return; }
    setHtml($('[data-pv-facts]'), playerFacts(p));
    const status = $('[data-pv-status]');
    if (status) status.textContent = STATUS_LABEL[statusOf(p)];
    const freeze = $('[data-pv-freeze]');
    if (freeze) setHtml(freeze, `${icon('freeze', 'sm')} ${p.frozen ? 'Unfreeze' : 'Freeze'}`);
    const heal = $('[data-pv-heal]');
    if (heal) setHtml(heal, `${icon('heart', 'sm')} ${p.status === 'DEAD' ? 'Revive' : 'Heal'}`);
    const metrics = $(`[data-sv-metrics="${p.id}"]`);
    if (metrics) setHtml(metrics, metricsHtml(p));
  }

  function closeOverlay() {
    const hadPlayer = state.dialog && state.dialog.kind === 'player';
    state.dialog = null;
    const layer = $('.layer');
    if (layer) { layer.classList.remove('on'); layer.innerHTML = ''; }
    if (hadPlayer) syncStreams();
  }

  /* ---------- multistream ---------- */
  VIEWS.multistream = {
    init() { shell('multistream', 'Multistream', "Watch selected players' live cameras"); },
    render() {
      state.watch = state.watch.filter((id) => findPlayer(id));
      const selected = state.watch.map(findPlayer).filter(Boolean);
      const n = selected.length;
      const cols = n <= 1 ? 1 : n <= 4 ? 2 : 3;
      setHtml(body('multistream'), `
        <div class="ms">
          <div class="ms-main">${n ? `<div class="ms-grid" data-css="grid-template-columns:repeat(${cols},minmax(0,1fr))">${selected.map((p) => streamViewer(p, n === 1)).join('')}</div>` : '<div class="ms-empty">Select a player on the right to start watching.</div>'}</div>
          <div class="ms-side">
            <div class="search-wrap">${icon('search')}<input class="input" data-ms-search placeholder="Search players…" value="${esc(state.msQuery)}"></div>
            <p class="xs muted m0">${n} / ${MAX_WATCH} streams selected</p>
            <div class="ms-list" data-ms-list></div>
          </div>
        </div>
        <p class="xs muted m0">Streams come straight from the player's game over WebRTC. At most ${MAX_WATCH} at once in game.</p>`);
      this.list();
      $('[data-ms-search]').addEventListener('input', (e) => { state.msQuery = e.target.value; this.list(); });
      syncStreams();
    },
    list() {
      const q = state.msQuery.trim().toLowerCase();
      const n = state.watch.length;
      const list = state.players.filter((p) => !q || p.name.toLowerCase().includes(q));
      const empty = state.players.length ? 'No players match your search.' : 'No players online yet.';
      setHtml($('[data-ms-list]'), list.length ? list.map((p) => {
        const on = state.watch.includes(p.id);
        const off = !on && n >= MAX_WATCH;
        const you = p.id === state.server.self ? ' <span class="xs muted">(you)</span>' : '';
        return `<label class="${off ? 'off' : ''}" data-ms-toggle="${p.id}"><span class="checkbox ${on ? 'on' : ''}">${icon('check')}</span><span class="trunc">${esc(p.name)}${you}</span><span class="xs muted">${p.id}</span></label>`;
      }).join('') : `<p class="xs muted pad8 m0">${empty}</p>`);
    },
    refresh() {
      state.players.forEach((p) => {
        const metrics = $(`[data-view="multistream"] [data-sv-metrics="${p.id}"]`);
        if (metrics) setHtml(metrics, metricsHtml(p));
      });
      if (state.watch.some((id) => !findPlayer(id))) this.render();
      else this.list();
    },
  };

  /* ---------- map ---------- */
  const MAP = { s: 0.3, tx: 0, ty: 0, style: 'satelite', selected: null, query: '', placed: false, drag: null, tilesFor: null };
  VIEWS.map = {
    init() {
      shell('map', 'Live Map', 'Every connected player on a map of San Andreas, updated live', true);
      setHtml(body('map'), `
        <div class="mapwrap" data-mapwrap>
          <div class="mapworld" data-mapworld><div data-maptiles></div><div data-mapblips></div></div>
          <div class="solid m-panel">
            <div class="m-head"><b>Players</b><span class="muted xs" data-mapcount>0</span></div>
            <div class="m-search"><div class="search-wrap nomax">${icon('search')}<input class="input" data-map-search placeholder="Find a player" autocomplete="off"></div></div>
            <div class="m-list" data-maplist></div>
          </div>
          <div class="m-tools">
            <div class="tabs" data-mapstyles></div>
            <div class="m-zoom"><button data-zoom="1.4" title="Zoom in">${icon('plus')}</button><button data-zoom="0.7" title="Zoom out">${icon('minus')}</button></div>
          </div>
          <div class="solid m-card" data-mapcard></div>
        </div>`);
      const wrap = $('[data-mapwrap]');
      wrap.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target.closest('.m-panel, .m-tools, .m-card, .blip')) return;
        e.preventDefault();
        MAP.drag = { x: e.clientX, y: e.clientY, tx: MAP.tx, ty: MAP.ty };
        wrap.classList.add('dragging');
        wrap.setPointerCapture(e.pointerId);
      });
      wrap.addEventListener('pointermove', (e) => {
        if (!MAP.drag) return;
        const k = sceneScale();
        MAP.tx = MAP.drag.tx + (e.clientX - MAP.drag.x) / k;
        MAP.ty = MAP.drag.ty + (e.clientY - MAP.drag.y) / k;
        this.apply();
      });
      const end = () => { MAP.drag = null; wrap.classList.remove('dragging'); };
      wrap.addEventListener('pointerup', end);
      wrap.addEventListener('pointercancel', end);
      wrap.addEventListener('wheel', (e) => {
        if (e.target.closest('.m-panel, .m-card')) return;
        e.preventDefault();
        const rect = wrap.getBoundingClientRect();
        const k = sceneScale();
        this.zoom(e.deltaY < 0 ? 1.18 : 1 / 1.18, (e.clientX - rect.left) / k, (e.clientY - rect.top) / k);
      }, { passive: false });
      $('[data-map-search]').addEventListener('input', (e) => { MAP.query = e.target.value; this.list(); });
    },
    tiles() {
      setHtml($('[data-mapstyles]'), MAP_STYLES.map(([k, l]) => `<button class="${MAP.style === k ? 'on' : ''}" data-map-style="${k}">${l}</button>`).join(''));
      if (MAP.tilesFor === MAP.style) return;
      MAP.tilesFor = MAP.style;
      const box = $('[data-maptiles]');
      box.innerHTML = '';
      for (let x = 0; x < 16; x += 1) {
        for (let y = 0; y < 16; y += 1) {
          const img = document.createElement('img');
          img.alt = '';
          img.draggable = false;
          img.style.left = `${x * 256}px`;
          img.style.top = `${y * 256}px`;
          img.src = tileUrl(MAP.style, x, y);
          box.append(img);
        }
      }
    },
    size() { const r = $('[data-mapwrap]').getBoundingClientRect(); const k = sceneScale(); return [r.width / k, r.height / k]; },
    center(x, y, scale = MAP.s) {
      const [w, h] = this.size();
      const [wx, wy] = toWorld(x, y);
      MAP.s = scale;
      MAP.tx = (w + 282) / 2 - wx * scale;
      MAP.ty = h / 2 - wy * scale;
      this.apply();
    },
    zoom(factor, cx, cy) {
      const [w, h] = this.size();
      const ox = cx === undefined ? w / 2 : cx;
      const oy = cy === undefined ? h / 2 : cy;
      const next = clamp(MAP.s * factor, 0.16, 2.5);
      MAP.tx = ox - (ox - MAP.tx) * (next / MAP.s);
      MAP.ty = oy - (oy - MAP.ty) * (next / MAP.s);
      MAP.s = next;
      this.apply();
    },
    apply() {
      const world = $('[data-mapworld]');
      world.style.transform = `translate(${MAP.tx}px, ${MAP.ty}px) scale(${MAP.s})`;
      world.style.setProperty('--inv', String(1 / MAP.s));
    },
    render() {
      this.tiles();
      if (!MAP.placed) { MAP.placed = true; requestAnimationFrame(() => this.center(-400, -400, 0.34)); }
      this.refresh();
    },
    refresh() {
      if (MAP.selected !== null && !findPlayer(MAP.selected)) MAP.selected = null;
      $('[data-mapcount]').textContent = String(state.players.length);
      this.blips();
      this.list();
      this.card();
    },
    blips() {
      setHtml($('[data-mapblips]'), state.players.map((p) => {
        const [wx, wy] = toWorld(p.x, p.y);
        const sel = p.id === MAP.selected;
        const pos = `left:${wx.toFixed(1)}px;top:${wy.toFixed(1)}px`;
        return `<button class="blip ${sel ? 'sel' : ''}" data-blip="${p.id}" title="${esc(p.name)}" data-css="${pos};--h:${-p.heading}deg;--c:${STATUS_COLOR[statusOf(p)]}">${BLIP}</button>${sel ? `<span class="blip-label" data-css="${pos}">${esc(p.name)}</span>` : ''}`;
      }).join(''));
    },
    list() {
      const q = MAP.query.trim().toLowerCase();
      setHtml($('[data-maplist]'), state.players.filter((p) => !q || p.name.toLowerCase().includes(q) || String(p.id) === q).map((p) => `
        <div class="m-row ${p.id === MAP.selected ? 'on' : ''}" data-blip="${p.id}" data-center="1">
          <span class="id">${p.id}</span><span class="nm">${esc(p.name)}</span>${statusBadge(p)}
        </div>`).join('') || '<p class="xs muted center pad16">No player matches.</p>');
    },
    card() {
      const p = MAP.selected === null ? null : findPlayer(MAP.selected);
      const card = $('[data-mapcard]');
      card.style.display = p ? '' : 'none';
      if (!p) return;
      const self = p.id === state.server.self;
      setHtml(card, `
        <div class="top">${avatar(p.name)}<div class="grow"><div class="fw6 trunc">${esc(p.name)}</div><div class="xs muted">ID ${p.id}, ${STATUS_LABEL[statusOf(p)]}${p.vehicle ? `, ${esc(p.vehicle.name)}` : ''}</div></div><button class="btn ghost icon-sm" data-map-close="1">${icon('x', 'sm')}</button></div>
        <div class="hprow"><span class="progress"><b data-css="width:${p.health}%"></b></span><span class="xs muted num">${p.health}</span></div>
        <div class="acts">
          <button class="btn outline sm" data-spectate="${p.id}" ${self ? 'disabled' : ''}>${icon('eye', 'sm')} Spectate</button>
          <button class="btn outline sm" data-goto="${p.id}" ${self ? 'disabled' : ''}>${icon('pin', 'sm')} Go to</button>
          <button class="btn sm" data-open-player="${p.id}">Open</button>
        </div>`);
    },
    select(id, center = false) {
      MAP.selected = id;
      const p = id === null ? null : findPlayer(id);
      if (p && center) this.center(p.x, p.y, Math.max(MAP.s, 0.8));
      this.refresh();
    },
  };

  /* ---------- globe (own canvas renderer, orthographic) ---------- */
  const D = Math.PI / 180;
  const GLOBE = {
    lon: 10, lat: 35, zoom: 1, anim: null, drag: null, selected: null, hover: null, flash: null, country: null,
    feedFolded: false, canvas: null, ctx: null, w: 0, h: 0, raf: 0, dirty: true,
  };
  const globePlayers = () => (state.data.globe && Array.isArray(state.data.globe.players) ? state.data.globe.players : []);
  VIEWS.globe = {
    init() {
      shell('globe', 'Globe', 'Where your players join from. Locations are blurred to an area of about 5 km before they reach the Panel.', true);
      setHtml(body('globe'), `
        <div class="globe-layout">
          <div class="stage gl-stage" data-glstage>
            <canvas class="gl-canvas" data-glcanvas></canvas>
            <section class="glass gl-feed" data-glfeed></section>
            <div class="gl-dock hidden" data-gldock></div>
            <div class="glass gl-zoom" data-glzoom>
              <button data-gl-zoom="in" title="Zoom in">${icon('plus', 'md')}</button>
              <button data-gl-zoom="out" title="Zoom out">${icon('minus', 'md')}</button>
              <button data-gl-zoom="home" title="Reset view">${icon('rotate', 'md')}</button>
            </div>
            <div class="glass gl-tip" data-gltip></div>
          </div>
          <div class="globe-side" data-glside></div>
        </div>`);
      GLOBE.canvas = $('[data-glcanvas]');
      GLOBE.ctx = GLOBE.canvas.getContext('2d');
      const canvas = GLOBE.canvas;
      const local = (e) => {
        const r = canvas.getBoundingClientRect();
        const k = sceneScale();
        return [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
      };
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const [x, y] = local(e);
        GLOBE.drag = { x, y, lon: GLOBE.lon, lat: GLOBE.lat, moved: false };
        GLOBE.anim = null;
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', (e) => {
        const [x, y] = local(e);
        if (GLOBE.drag) {
          const dx = x - GLOBE.drag.x;
          const dy = y - GLOBE.drag.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) GLOBE.drag.moved = true;
          const k = 90 / (this.radius() || 1);
          GLOBE.lon = GLOBE.drag.lon - dx * k;
          GLOBE.lat = clamp(GLOBE.drag.lat + dy * k, -80, 80);
          this.invalidate();
          return;
        }
        const hit = this.hit(x, y);
        if ((hit && hit.license) !== (GLOBE.hover && GLOBE.hover.license)) {
          GLOBE.hover = hit;
          this.tip(x, y);
        } else if (hit) {
          this.tip(x, y);
        }
      });
      const end = (e) => {
        if (!GLOBE.drag) return;
        const moved = GLOBE.drag.moved;
        GLOBE.drag = null;
        if (!moved && e) {
          const [x, y] = local(e);
          const hit = this.hit(x, y);
          if (hit) this.select(hit);
        }
      };
      canvas.addEventListener('pointerup', end);
      canvas.addEventListener('pointercancel', () => { GLOBE.drag = null; });
      canvas.addEventListener('pointerleave', () => { GLOBE.hover = null; this.tip(); });
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        GLOBE.zoom = clamp(GLOBE.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 0.8, 7);
        this.invalidate();
      }, { passive: false });
    },
    load() { query('globe'); },
    render() {
      this.side();
      this.feed();
      this.dock();
      this.invalidate();
    },
    radius() { return Math.min(GLOBE.w, GLOBE.h) * 0.42 * GLOBE.zoom; },
    project(lon, lat) {
      const R = this.radius();
      const phi = lat * D;
      const lam = (lon - GLOBE.lon) * D;
      const phi0 = GLOBE.lat * D;
      const cosPhi = Math.cos(phi);
      const x = R * cosPhi * Math.sin(lam);
      const y = R * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * cosPhi * Math.cos(lam));
      const visible = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * cosPhi * Math.cos(lam) >= 0;
      return [GLOBE.w / 2 + x, GLOBE.h / 2 - y, visible, x, y];
    },
    invalidate() {
      GLOBE.dirty = true;
      if (!GLOBE.raf) GLOBE.raf = requestAnimationFrame(() => this.frame());
    },
    frame() {
      GLOBE.raf = 0;
      if (!visible('globe')) return;
      const now = performance.now();
      if (GLOBE.anim) {
        const t = clamp((now - GLOBE.anim.start) / GLOBE.anim.ms, 0, 1);
        const ease = 1 - Math.pow(1 - t, 3);
        GLOBE.lon = GLOBE.anim.lon0 + GLOBE.anim.dLon * ease;
        GLOBE.lat = GLOBE.anim.lat0 + GLOBE.anim.dLat * ease;
        GLOBE.zoom = GLOBE.anim.z0 + (GLOBE.anim.z1 - GLOBE.anim.z0) * ease;
        if (t >= 1) {
          const done = GLOBE.anim.done;
          GLOBE.anim = null;
          if (done) done();
        }
      }
      if (GLOBE.flash && now > GLOBE.flash.until) GLOBE.flash = null;
      this.draw(now);
      const pulsing = globePlayers().some((p) => p.recent);
      if (GLOBE.anim || GLOBE.flash || pulsing || GLOBE.drag) GLOBE.raf = requestAnimationFrame(() => this.frame());
    },
    resize() {
      const canvas = GLOBE.canvas;
      const stage = $('[data-glstage]');
      const k = sceneScale();
      const r = stage.getBoundingClientRect();
      const w = Math.max(10, r.width / k);
      const h = Math.max(10, r.height / k);
      const ratio = (window.devicePixelRatio || 1) * k;
      if (GLOBE.w !== w || GLOBE.h !== h || canvas.width !== Math.round(w * ratio)) {
        GLOBE.w = w;
        GLOBE.h = h;
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      GLOBE.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    },
    draw(now) {
      this.resize();
      const ctx = GLOBE.ctx;
      const R = this.radius();
      const cx = GLOBE.w / 2;
      const cy = GLOBE.h / 2;
      ctx.clearRect(0, 0, GLOBE.w, GLOBE.h);
      const glow = ctx.createRadialGradient(cx, cy, R * 0.8, cx, cy, R * 1.35);
      glow.addColorStop(0, 'rgba(229,53,42,0.18)');
      glow.addColorStop(1, 'rgba(229,53,42,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, GLOBE.w, GLOBE.h);
      const ocean = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
      ocean.addColorStop(0, '#1d1214');
      ocean.addColorStop(1, '#0b0607');
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fillStyle = ocean;
      ctx.fill();

      ctx.lineWidth = 0.6;
      ctx.strokeStyle = 'rgba(239,231,230,0.06)';
      for (let lon = -180; lon < 180; lon += 30) this.line((t) => [lon, -90 + t * 180]);
      for (let lat = -60; lat <= 60; lat += 30) this.line((t) => [-180 + t * 360, lat]);

      const flashIso = GLOBE.flash ? GLOBE.flash.iso : null;
      for (const country of countries()) {
        ctx.beginPath();
        let any = false;
        for (const ring of country.rings) {
          let started = false;
          for (let i = 0; i < ring.length; i += 1) {
            const [x, y, vis, px, py] = this.project(ring[i][0], ring[i][1]);
            if (vis) any = true;
            let sx = x;
            let sy = y;
            if (!vis) {
              const len = Math.hypot(px, py) || 1;
              sx = cx + px / len * R;
              sy = cy - py / len * R;
            }
            if (!started) { ctx.moveTo(sx, sy); started = true; } else ctx.lineTo(sx, sy);
          }
          ctx.closePath();
        }
        if (!any) continue;
        ctx.fillStyle = country.iso === flashIso ? 'rgba(229,53,42,0.55)' : country.iso === GLOBE.country ? '#3d1f21' : '#2a1b1d';
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(239,231,230,0.14)';
        ctx.lineWidth = 0.5;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,91,79,0.35)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const pulse = (now / 1700) % 1;
      for (const p of globePlayers()) {
        const [x, y, vis] = this.project(p.lon, p.lat);
        if (!vis) continue;
        const sel = GLOBE.selected === p.license;
        const r = sel ? 7 : 5;
        if (p.recent) {
          ctx.beginPath();
          ctx.arc(x, y, r + pulse * 18, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(241,220,216,${(1 - pulse) * 0.8})`;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, r + 3, 0, Math.PI * 2);
        ctx.fillStyle = sel ? 'rgba(143,42,34,0.55)' : 'rgba(143,42,34,0.28)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = p.online ? '#a3302a' : '#5a2a28';
        ctx.fill();
        ctx.lineWidth = sel ? 2 : 1.5;
        ctx.strokeStyle = sel ? '#ffffff' : '#f1dcd8';
        ctx.stroke();
        if (p.vpn === true) {
          ctx.beginPath();
          ctx.moveTo(x + 9, y - 14);
          ctx.lineTo(x + 16, y - 2);
          ctx.lineTo(x + 2, y - 2);
          ctx.closePath();
          ctx.fillStyle = '#f59e0b';
          ctx.fill();
        }
      }
    },
    line(at) {
      const ctx = GLOBE.ctx;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= 60; i += 1) {
        const [lon, lat] = at(i / 60);
        const [x, y, vis] = this.project(lon, lat);
        if (vis) { if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; } } else pen = false;
      }
      ctx.stroke();
    },
    hit(x, y) {
      let best = null;
      let bestD = 12;
      for (const p of globePlayers()) {
        const [px, py, vis] = this.project(p.lon, p.lat);
        if (!vis) continue;
        const d = Math.hypot(px - x, py - y);
        if (d < bestD) { bestD = d; best = p; }
      }
      return best;
    },
    tip(x, y) {
      const tip = $('[data-gltip]');
      const p = GLOBE.hover;
      if (!p || x === undefined) { tip.classList.remove('on'); return; }
      setHtml(tip, `<div class="t1">${esc(p.name)}${p.online ? ' <span class="badge b-emerald">online</span>' : ''}</div>
        <div class="t2">${flag(p.country)} ${esc(countryName(p.country))}</div>
        <div class="t3">joined ${fmtRelative(p.joinedAt)}${p.vpn === true ? ', VPN or proxy' : ''}</div>`);
      tip.style.left = `${clamp(x + 14, 0, GLOBE.w - 270)}px`;
      tip.style.top = `${clamp(y + 14, 0, GLOBE.h - 110)}px`;
      tip.classList.add('on');
    },
    flyTo(lat, lon, zoom, done) {
      let dLon = ((lon - GLOBE.lon + 540) % 360) - 180;
      GLOBE.anim = { start: performance.now(), ms: 900, lon0: GLOBE.lon, lat0: GLOBE.lat, dLon, dLat: clamp(lat, -80, 80) - GLOBE.lat, z0: GLOBE.zoom, z1: zoom, done };
      this.invalidate();
    },
    select(p) {
      GLOBE.selected = p.license;
      this.flyTo(p.lat, p.lon, Math.max(GLOBE.zoom, 2.6), () => this.dock());
      this.dock();
    },
    closeDock() {
      GLOBE.selected = null;
      this.dock();
      this.invalidate();
    },
    dock() {
      const g = globePlayers().find((p) => p.license === GLOBE.selected) || null;
      const live = g && g.serverId ? findPlayer(g.serverId) : null;
      const dock = $('[data-gldock]');
      dock.classList.toggle('hidden', !g);
      $('[data-glzoom]').classList.toggle('shifted', Boolean(g));
      if (!g) { dock.innerHTML = ''; syncStreams(); return; }
      const joined = `<div class="joined-tile"><div class="k">${icon('pin', 'xs')} Joined from</div><div class="v">${flag(g.country)} ${esc(countryName(g.country))}</div><div class="h">approximate area, about 5 km, joined ${fmtRelative(g.joinedAt)}</div></div>`;
      if (live) {
        setHtml(dock, playerDock(live, { backKey: 'globe', backLabel: 'Globe', fill: true, extra: joined }));
      } else {
        setHtml(dock, `<div class="glass dock fill"><div class="dock-head"><button class="btn ghost xs" data-dock-back="globe">${icon('arrowLeft', 'xs')} Globe</button><p>${esc(g.name)}</p><span class="status-tag">Offline</span></div>
          <div class="dock-body">${joined}<p class="xs muted m0">This player has left the server. Recent joins stay on the globe for 15 minutes.</p>
          <button class="btn outline sm" data-lookup-license="${esc(g.license)}" data-lookup-name="${esc(g.name)}">${icon('search', 'sm')} Look up</button></div></div>`);
      }
      syncStreams();
    },
    focusCountry(code) {
      GLOBE.country = code;
      const here = globePlayers().filter((p) => p.country === code);
      if (here.length) {
        const lat = here.reduce((s, p) => s + p.lat, 0) / here.length;
        const lon = here.reduce((s, p) => s + p.lon, 0) / here.length;
        this.flyTo(lat, lon, 2.2);
      }
      GLOBE.flash = { iso: code, until: performance.now() + 1600 };
      this.side();
      this.invalidate();
    },
    side() {
      const counts = {};
      globePlayers().filter((p) => p.online).forEach((p) => { counts[p.country] = (counts[p.country] || 0) + 1; });
      const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const max = sorted.length ? sorted[0][1] : 1;
      const joins = state.data.globe ? state.data.globe.joins24h : null;
      setHtml($('[data-glside]'), `
        <div class="card">
          <div class="card-header"><span class="card-title">Today</span></div>
          <div class="mini-stats"><div><small>Joins (24 h)</small><b>${joins === null || joins === undefined ? '–' : joins}</b></div><div><small>Countries</small><b>${sorted.length}</b></div></div>
        </div>
        <div class="card grow-card">
          <div class="card-header"><span class="card-title">Players by country</span><span class="xs muted">online now</span></div>
          <div class="country-list">${sorted.length ? sorted.map(([code, n]) => `
            <div class="country ${GLOBE.country === code ? 'on' : ''}" data-country="${esc(code)}">
              ${flag(code)}
              <div class="grow"><div class="cname trunc">${esc(countryName(code))}</div><div class="bar"><b data-css="width:${(n / max * 100).toFixed(1)}%"></b></div></div>
              <span class="muted num">${n}</span>
            </div>`).join('') : '<p class="xs muted pad8">No locations yet. A player gets a location when they join.</p>'}</div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title">Allowed countries</span><span class="badge b-muted">Owner only</span></div>
          <div class="card-content card-desc">Which countries may join is set in the Panel by the owner.</div>
        </div>`);
    },
    feed() {
      const recent = globePlayers().filter((p) => p.recent).sort((a, b) => b.joinedAt - a.joinedAt);
      const feed = $('[data-glfeed]');
      setHtml(feed, `
        <div class="feed-head"><h3>Recent joins</h3><button class="fold-btn ${GLOBE.feedFolded ? 'up' : ''}" data-gl-fold="feed">${icon('chevDown')}</button></div>
        <div class="fold ${GLOBE.feedFolded ? 'shut' : ''}"><div><ul>${recent.length ? recent.map((g) => `
          <li data-gl-pick="${esc(g.license)}">${flag(g.country)}<div class="minw0"><b>${esc(g.name)}</b><span>${esc(countryName(g.country))}</span></div><time>${fmtRelative(g.joinedAt)}</time></li>`).join('')
          : '<li class="feed-empty">No new joins yet. Players stay on this list for 15 minutes after they join.</li>'}</ul></div></div>`);
      feed.classList.toggle('folded', GLOBE.feedFolded);
    },
  };

  /* ---------- bans ---------- */
  VIEWS.bans = {
    init() {
      shell('bans', 'Bans', '');
      setHtml(body('bans'), `<div class="search-wrap">${icon('search')}<input class="input" data-ban-search placeholder="Search by player, detection or reason…"></div><div data-bantable></div>`);
      let timer = null;
      $('[data-ban-search]').addEventListener('input', (e) => {
        state.banQuery = e.target.value;
        clearTimeout(timer);
        timer = setTimeout(() => this.load(), 350);
      });
    },
    load() { query('bans', { query: state.banQuery.trim() || undefined }); },
    render() {
      const data = state.data.bans;
      descOf('bans').textContent = data ? `${data.active} active bans` : 'Loading…';
      const list = data ? data.bans : [];
      setHtml($('[data-bantable]'), `<div class="bordered"><table class="tbl"><thead><tr><th>Player</th><th>Detection</th><th>Reason</th><th>Banned by</th><th>Date</th><th>Evidence</th><th class="right">Action</th></tr></thead><tbody>${list.map((b) => `
        <tr class="click" data-ban-open="${esc(b.id)}">
          <td class="fw5">${esc(b.playerName)}</td>
          <td><span class="badge">${esc(b.detectionType)}</span></td>
          <td class="muted"><div class="trunc maxw256">${b.reason ? esc(b.reason) : '<span class="muted">Panel admins only</span>'}</div></td>
          <td>${esc(b.bannedBy || '–')}</td>
          <td class="muted">${fmtDate(b.bannedAt)}</td>
          <td>${b.evidence ? '<span class="badge b-emerald">Stored</span>' : '<span class="muted">–</span>'}</td>
          <td class="right">${state.admin.bans ? `<button class="btn ghost icon-sm t-destructive" data-unban="${esc(b.id)}" title="Unban">${icon('trash')}</button>` : ''}</td>
        </tr>`).join('')}</tbody></table>${list.length ? '' : `<p class="empty-row">${data ? 'No bans found.' : 'Loading…'}</p>`}</div>`);
    },
    sheet(id) {
      const b = state.data.bans && state.data.bans.bans.find((x) => x.id === id);
      if (!b) return;
      closeOverlay();
      state.dialog = { kind: 'sheet', id };
      setHtml($('.layer'), `
        <div class="sheet">
          <button class="btn ghost icon-sm sheet-x" data-close-dialog="1">${icon('x')}</button>
          <div class="sheet-head"><h2>${esc(b.playerName)}</h2><p>${b.detectionType === 'Manuell' ? 'Manual ban' : 'Automated ban receipt'}</p></div>
          <div class="sheet-body">
            <section class="receipt">
              <p class="cap">Ban-Receipt</p>
              <div><p class="k">Ban ID</p><p class="mono xs breakall copyable">${esc(b.id)}</p></div>
              <div><p class="k">License</p><p class="mono xs breakall copyable">${esc(b.playerLicense)}</p></div>
            </section>
            <div><p class="k">Detection</p><span class="badge">${esc(b.detectionType)}</span></div>
            <div><p class="k">Reason</p><p>${b.reason ? esc(b.reason) : '<span class="muted">Only panel admins see ban reasons.</span>'}</p></div>
            <div><p class="k">Banned by</p><p>${esc(b.bannedBy || '–')}</p></div>
            <div><p class="k">Date</p><p>${fmtDate(b.bannedAt)}</p></div>
            <div><p class="k">Expires</p><p>${b.expiresAt ? fmtDate(b.expiresAt) : 'Never'}</p></div>
            <div><p class="k">Evidence</p><p class="muted">${b.evidence ? 'A video is stored. Open this ban in the Panel to watch it.' : '–'}</p></div>
            <div><p class="k">Identifiers</p><div class="idents">${(b.identifiers || []).map((i) => `<div><span class="badge">${esc(i.type)}</span><span class="v copyable">${esc(i.value)}</span></div>`).join('') || '<div><span class="muted">–</span></div>'}</div></div>
          </div>
          <div class="sheet-foot">${state.admin.bans ? `<button class="btn outline t-destructive" data-unban="${esc(b.id)}">${icon('trash')} Unban</button>` : ''}</div>
        </div>`);
      $('.layer').classList.add('on');
    },
  };

  /* ---------- lookup ---------- */
  const ID_META = { license: ['License', 'idCard'], license2: ['License 2', 'idCard'], discord: ['Discord', 'message'], steam: ['Steam', 'gamepad'], fivem: ['FiveM', 'server'], xbl: ['Xbox', 'gamepad'], live: ['Live', 'gamepad'], hwid: ['HWID', 'fingerprint'] };
  VIEWS.lookup = {
    init() {
      shell('lookup', 'Identifier Lookup', 'Search by any FiveM identifier or name');
      setHtml(body('lookup'), `
        <form class="lookup-form" data-luform>
          <div class="combo">${icon('search', 'lead')}<input class="input" data-luinput placeholder="Name, license, Steam, Discord or HWID" autocomplete="off"><div class="suggest" data-lusuggest></div></div>
          <button class="btn lg" type="submit" data-lusubmit disabled>Look up</button>
        </form>
        <div data-luresults></div>`);
      const input = $('[data-luinput]');
      input.addEventListener('input', (e) => { state.luQuery = e.target.value; $('[data-lusubmit]').disabled = state.luQuery.trim().length < 2; this.suggest(); });
      input.addEventListener('blur', () => setTimeout(() => { $('[data-lusuggest]').style.display = 'none'; }, 150));
      $('[data-luform]').addEventListener('submit', (e) => {
        e.preventDefault();
        const value = state.luQuery.trim();
        if (value.length < 2) return;
        this.search(value);
      });
    },
    search(value, label) {
      state.luTarget = { query: value, label: label || value };
      state.data.lookup = null;
      $('[data-lusuggest]').style.display = 'none';
      query('lookup', { query: value });
      this.render();
    },
    suggest() {
      const q = state.luQuery.trim().toLowerCase();
      const box = $('[data-lusuggest]');
      if (q.length < 2) { box.style.display = 'none'; return; }
      const hits = state.players.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 8);
      box.style.display = hits.length ? 'block' : 'none';
      setHtml(box, hits.map((p) => `<button type="button" data-lu-pick="${esc(p.license)}" data-lu-name="${esc(p.name)}">${avatar(p.name)}<span class="grow"><span class="block fw5">${esc(p.name)}</span><span class="mono xs muted trunc block">${esc(p.license)}</span></span><span class="badge b-emerald">online</span></button>`).join(''));
    },
    render() {
      const results = $('[data-luresults]');
      const target = state.luTarget;
      if (!target) {
        setHtml(results, `<div class="dashed"><span class="icon-circle">${icon('userSearch', 'lg')}</span><p class="fw5">Find a player</p><p class="muted fs14 maxw448">Type at least two letters of a name and pick a suggestion, or paste a full identifier such as a license, Steam, Discord or HWID value.</p></div>`);
        return;
      }
      const data = state.data.lookup;
      if (!data) {
        setHtml(results, `<div class="dashed">${icon('loader', 'lg spin')}<p class="fw5">Searching for "${esc(target.label)}"</p></div>`);
        return;
      }
      const players = data.players || [];
      if (!players.length) {
        setHtml(results, `<div class="dashed"><span class="muted">${icon('search', 'lg')}</span><p class="fw5">No matches for "${esc(target.label)}"</p><p class="muted fs14">Check the spelling or try another identifier of the player.</p></div>`);
        return;
      }
      setHtml(results, `<div class="lu-list">
        <p class="muted m0 fs14">${players.length === 1 ? '1 player' : `${players.length} players`} found for <span class="fw5 fg">"${esc(target.label)}"</span></p>
        ${players.map((r) => {
          const banned = r.bans.some((b) => b.active);
          const online = state.players.find((p) => p.license === r.license);
          return `
          <article class="lu-card ${banned ? 'banned' : ''}">
            <header class="lu-head">${avatar(r.name, 'lg', banned)}<div class="grow"><h2 class="trunc">${esc(r.name)}</h2><p class="mono xs muted trunc copyable m0">${esc(r.license)}</p></div>
              ${online ? `<button class="btn outline sm" data-open-player="${online.id}">${icon('eye', 'sm')} Online, open</button>` : ''}
              ${banned ? `<span class="badge b-primary banned-badge">${icon('shieldAlert', 'xs')} Banned</span>` : '<span class="badge b-emerald">No active ban</span>'}</header>
            <div class="lu-tiles">
              <div class="stat-tile"><span class="ic">${icon('clock')}</span><div><p class="up-label m0">Playtime</p><b>${playtime(r.playTimeMinutes)}</b></div></div>
              <div class="stat-tile"><span class="ic">${icon('calendarPlus')}</span><div><p class="up-label m0">First joined</p><b>${fmtRelative(r.firstJoin)}</b><small>${fmtDate(r.firstJoin)}</small></div></div>
              <div class="stat-tile"><span class="ic">${icon('history')}</span><div><p class="up-label m0">Last seen</p><b>${fmtRelative(r.lastJoin)}</b><small>${fmtDate(r.lastJoin)}</small></div></div>
            </div>
            ${r.note ? `<section class="lu-note">${icon('note', 'sm')}<span>${esc(r.note)}</span></section>` : ''}
            ${r.bans.length ? `<section class="lu-ids"><h3>Bans <span>${r.bans.length}</span></h3><div class="lu-bans">${r.bans.map((b) => `<span class="badge ${b.active ? 'b-primary' : 'b-muted'}">${esc(b.detectionType)}, ${fmtDate(b.bannedAt)}${b.active ? '' : ', revoked'}</span>`).join('')}</div></section>` : ''}
            <section class="lu-ids"><h3>Identifiers <span>${r.identifiers.length}</span></h3><div class="id-grid">${r.identifiers.map((i) => {
              const meta = ID_META[i.type] || [i.type, 'idCard'];
              return `<button class="id-chip" data-copy="${esc(i.value)}"><span class="ic">${icon(meta[1])}</span><span class="grow"><span class="up-label">${esc(meta[0])}</span><span class="val">${esc(i.value)}</span></span></button>`;
            }).join('')}</div></section>
          </article>`;
        }).join('')}</div>`);
    },
  };

  /* ---------- logs ---------- */
  const LOG_TABS = [['all', 'All'], ['detection', 'Detections'], ['warning', 'Warnings'], ['critical', 'Critical'], ['info', 'Info']];
  VIEWS.logs = {
    init() { shell('logs', 'Logs', 'System and anti-cheat events for this server'); },
    load() { query('logs', { severity: state.logTab }); },
    render() {
      const rows = state.data.logs[state.logTab];
      setHtml(body('logs'), `
        <div class="tabs">${LOG_TABS.map(([k, l]) => `<button class="${state.logTab === k ? 'on' : ''}" data-log-tab="${k}">${l}</button>`).join('')}</div>
        <div class="card p0">${rows ? (rows.map((log) => `
          <div class="log-row"><div class="trunc"><p class="trunc fs14">${esc(log.message)}</p><p class="xs muted">${esc(log.category)}${log.playerName ? `, ${esc(log.playerName)}` : ''}, ${fmtDate(log.at)}</p></div>${severityBadge(log.severity)}</div>`).join('') || '<p class="empty-row">No logs in this category.</p>') : '<p class="empty-row">Loading…</p>'}
        </div>`);
    },
  };

  /* ---------- live streams (this page is the WebRTC viewer) ---------- */
  // Keyed by server ID. The server issues the stream ID; the player's page answers the offer we send.
  const STREAMS = new Map();
  let streamRef = 0;
  function wantedStreams() {
    const want = new Set();
    if (!state.open) return want;
    if (state.view === 'multistream') state.watch.forEach((id) => want.add(id));
    if (state.dialog && state.dialog.kind === 'player') want.add(state.dialog.id);
    if (state.view === 'globe' && GLOBE.selected) {
      const g = globePlayers().find((p) => p.license === GLOBE.selected);
      if (g && g.serverId && findPlayer(g.serverId)) want.add(g.serverId);
    }
    return want;
  }
  function syncStreams() {
    const want = wantedStreams();
    for (const [id, entry] of STREAMS) if (!want.has(id)) stopStream(id, entry);
    for (const id of want) if (!STREAMS.has(id)) startStream(id);
    attachVideos();
  }
  function startStream(id) {
    const p = findPlayer(id);
    if (!p) return;
    streamRef += 1;
    STREAMS.set(id, {
      ref: streamRef, streamId: null, pc: null, media: null, status: 'connecting', iceServers: [], queued: [],
      startedAt: Date.now(), statsTimer: null, diag: null, endReason: '',
    });
    post('stream_start', { ref: streamRef, target: p.id, license: p.license, epoch: p.epoch });
  }
  function stopStream(id, entry) {
    STREAMS.delete(id);
    clearInterval(entry.statsTimer);
    if (entry.streamId) post('stream_stop', { streamId: entry.streamId });
    if (entry.pc) { try { entry.pc.close(); } catch (error) { /* already closed */ } }
  }
  // A card is live only once frames are decoded; a received track alone can still be a black box.
  // Until then the card shows what the connection is doing, which is the only clue in game.
  const STREAM_VIDEO_DEADLINE_MS = 20000;
  const STREAM_RELAY_DEADLINE_MS = 8000;
  // Candidates go out in small batches, one request each, so a burst of streams stays inside the
  // server's ingame_admin rate bucket.
  function flushLocalCandidates(entry) {
    if (entry.flushTimer || !entry.localCandidates.length) return;
    entry.flushTimer = setTimeout(() => {
      entry.flushTimer = null;
      if (!entry.streamId || !entry.localCandidates.length) return;
      const batch = entry.localCandidates.splice(0, 8);
      post('stream_ice', { streamId: entry.streamId, candidates: batch });
      if (entry.localCandidates.length) flushLocalCandidates(entry);
    }, 150);
  }
  const STREAM_START_ERRORS = {
    stale_target: 'the player is no longer online',
    stream_limit: 'too many streams at once',
    unavailable: "the player's game could not start a stream",
    stream_unavailable: 'the player already has too many viewers',
  };
  async function pollStreamStats(id, entry) {
    const pc = entry.pc;
    if (!pc || STREAMS.get(id) !== entry) { clearInterval(entry.statsTimer); return; }
    const diag = { ice: pc.iceConnectionState, local: '', remote: '', bytes: 0, frames: 0, fps: 0 };
    try {
      const stats = await pc.getStats();
      const byId = new Map();
      stats.forEach((report) => byId.set(report.id, report));
      stats.forEach((report) => {
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          diag.bytes = num(report.bytesReceived);
          diag.frames = num(report.framesDecoded);
          diag.fps = Math.round(num(report.framesPerSecond));
        }
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          const pair = byId.get(report.selectedCandidatePairId);
          const local = pair && byId.get(pair.localCandidateId);
          const remote = pair && byId.get(pair.remoteCandidateId);
          diag.local = local ? `${local.candidateType}${local.relayProtocol ? `/${local.relayProtocol}` : ''}` : '';
          diag.remote = remote ? remote.candidateType : '';
        }
      });
    } catch (error) { /* closed while reading */ }
    if (STREAMS.get(id) !== entry) return;
    entry.diag = diag;
    if (diag.frames > 0 && entry.status !== 'live') setStreamStatus(id, entry, 'live');
    else if (entry.status !== 'live' && entry.status !== 'ended' && Date.now() - entry.startedAt > STREAM_VIDEO_DEADLINE_MS) {
      if (!entry.answered) entry.endReason = "the player's game never answered (no capture there)";
      else if (diag.ice === 'connected' || diag.ice === 'completed') entry.endReason = `connected, but no video arrived (${diag.bytes} bytes)`;
      else entry.endReason = `no connection (ICE ${diag.ice})`;
      setStreamStatus(id, entry, 'ended');
    } else {
      attachVideos();
    }
  }
  function streamDiagText(entry) {
    const d = entry.diag;
    if (!entry.pc) return 'Connecting';
    if (!entry.answered) return "Waiting for the player's game";
    if (!d) return 'Connecting';
    if (d.ice === 'connected' || d.ice === 'completed') {
      const path = d.local ? ` via ${d.local}${d.remote ? ` to ${d.remote}` : ''}` : '';
      return d.bytes > 0 ? `Connected${path}, ${Math.round(d.bytes / 1024)} KB received, waiting for frames` : `Connected${path}, waiting for video`;
    }
    return `Connecting (ICE ${d.ice})`;
  }
  function streamById(streamId) {
    for (const [id, entry] of STREAMS) if (entry.streamId === streamId) return [id, entry];
    return [null, null];
  }
  function setStreamStatus(id, entry, status) {
    entry.status = status;
    if (status === 'ended') clearInterval(entry.statsTimer);
    attachVideos();
  }
  function attachVideos() {
    if (!root) return;
    root.querySelectorAll('[data-video]').forEach((video) => {
      const id = Number(video.dataset.video);
      const entry = STREAMS.get(id);
      const stateEl = root.querySelector(`[data-sv-state="${id}"]`);
      if (entry && entry.media && video.srcObject !== entry.media) {
        video.srcObject = entry.media;
        const playing = video.play();
        if (playing && playing.catch) playing.catch(() => {});
      }
      if (stateEl) {
        let text = '';
        if (!entry) text = `${icon('videoOff')} Not streaming`;
        else if (entry.status === 'connecting') text = `${icon('loader', 'spin')} ${esc(streamDiagText(entry))}`;
        else if (entry.status === 'ended') {
          const why = entry.endReason ? `<span class="xs">${esc(entry.endReason)}</span>` : '';
          text = `${icon('videoOff')} Stream ended ${why} <button class="btn outline xs" data-stream-retry="${id}">Retry</button>`;
        }
        stateEl.classList.toggle('on', Boolean(text));
        if (stateEl.dataset.text !== text) { stateEl.dataset.text = text; setHtml(stateEl, text); }
      }
    });
  }
  async function makeOffer(id, entry) {
    if (entry.pc) return;
    // Relay only, so a watched player never learns the admin's address. Watching yourself is the one
    // exception: both ends are this game, so the direct local path is allowed (testing alone on a server).
    const relay = id !== state.server.self && entry.iceServers.some((server) => server && server.username);
    const pc = new RTCPeerConnection({
      iceServers: entry.iceServers,
      iceTransportPolicy: relay ? 'relay' : 'all',
      bundlePolicy: 'max-bundle',
      iceCandidatePoolSize: 0,
    });
    entry.pc = pc;
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (event) => {
      entry.media = event.streams && event.streams[0] ? event.streams[0] : new MediaStream([event.track]);
      attachVideos();
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState) && STREAMS.get(id) === entry && entry.status !== 'ended') {
        entry.endReason = `no connection (${pc.connectionState}${relay ? ', relay only' : ''})`;
        setStreamStatus(id, entry, 'ended');
      }
    };
    clearInterval(entry.statsTimer);
    entry.statsTimer = setInterval(() => pollStreamStats(id, entry), 1000);
    // Same as the Panel viewer: the offer goes out at once and every candidate follows as it is
    // found. A relay reached only over TCP (UDP dropped, e.g. behind a VPN) can take longer than any
    // fixed gathering wait, and a candidate the player never hears of cannot be used.
    entry.localCandidates = [];
    entry.offerSent = false;
    entry.sawRelay = false;
    pc.onicecandidate = (event) => {
      if (!event.candidate || STREAMS.get(id) !== entry) return;
      if (/ typ relay\b/.test(event.candidate.candidate)) entry.sawRelay = true;
      entry.localCandidates.push(event.candidate.toJSON());
      if (entry.offerSent) flushLocalCandidates(entry);
    };
    if (relay) {
      setTimeout(() => {
        if (STREAMS.get(id) === entry && !entry.sawRelay && entry.status !== 'ended' && entry.status !== 'live') {
          entry.endReason = 'the relay server gave this game no address (relay blocked on this network?)';
          setStreamStatus(id, entry, 'ended');
        }
      }, STREAM_RELAY_DEADLINE_MS);
    }
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (STREAMS.get(id) !== entry) return;
      post('stream_offer', { streamId: entry.streamId, offer: { type: 'offer', sdp: pc.localDescription.sdp } });
      entry.offerSent = true;
      flushLocalCandidates(entry);
    } catch (error) {
      entry.endReason = `offer failed: ${String((error && error.message) || error).slice(0, 80)}`;
      setStreamStatus(id, entry, 'ended');
    }
  }
  async function onStreamMessage(m) {
    if (m.ev === 'issued' || m.ev === 'failed') {
      let found = null;
      for (const [id, entry] of STREAMS) if (entry.ref === m.ref) found = [id, entry];
      if (!found) {
        if (m.ev === 'issued' && m.streamId) post('stream_stop', { streamId: m.streamId });
        return;
      }
      const [id, entry] = found;
      if (m.ev === 'failed') {
        entry.endReason = STREAM_START_ERRORS[m.error] || String(m.error || 'not started').slice(0, 64);
        setStreamStatus(id, entry, 'ended');
        if (m.error === 'stream_limit') toast(`At most ${MAX_WATCH} streams at once`, true);
        return;
      }
      entry.streamId = m.streamId;
      entry.iceServers = Array.isArray(m.iceServers) ? m.iceServers : [];
      return;
    }
    const [id, entry] = streamById(m.streamId);
    if (!entry) return;
    if (m.ev === 'stream_started') {
      makeOffer(id, entry);
    } else if (m.ev === 'answer' && entry.pc && m.answer) {
      try {
        entry.answered = true;
        await entry.pc.setRemoteDescription(m.answer);
        for (const candidate of entry.queued) { try { await entry.pc.addIceCandidate(candidate); } catch (error) { /* stale candidate */ } }
        entry.queued = [];
      } catch (error) {
        entry.endReason = `answer rejected: ${String((error && error.message) || error).slice(0, 80)}`;
        setStreamStatus(id, entry, 'ended');
      }
    } else if (m.ev === 'ice_candidate' && m.candidate) {
      if (entry.pc && entry.pc.remoteDescription) {
        try { await entry.pc.addIceCandidate(m.candidate); } catch (error) { /* stale candidate */ }
      } else if (entry.queued.length < 32) {
        entry.queued.push(m.candidate);
      }
    } else if (m.ev === 'stream_stopped' || m.ev === 'stream_error') {
      entry.streamId = null;
      if (entry.pc) { try { entry.pc.close(); } catch (error) { /* already closed */ } }
      entry.pc = null;
      entry.endReason = typeof m.reason === 'string' && m.reason ? `player side: ${m.reason.slice(0, 80)}` : 'stopped on the player side';
      setStreamStatus(id, entry, 'ended');
    }
  }

  /* ---------- navigation ---------- */
  function renderNav() {
    setHtml($('.nav'), NAV.map(([key, label, ic]) => `<button class="${state.view === key ? 'on' : ''}" data-nav="${key}">${icon(ic)}<span>${label}</span></button>`).join(''));
  }
  function setView(view) {
    state.view = view;
    root.querySelectorAll('[data-view]').forEach((el) => el.classList.toggle('on', el.dataset.view === view));
    renderNav();
    const v = VIEWS[view];
    if (v.load) v.load();
    v.render();
    syncStreams();
  }

  /* ---------- dialogs ---------- */
  function openDialog(kind, target) {
    if (!target) return;
    state.dialog = { kind, target };
    const views = {
      ban: () => `<div><h2>Ban ${esc(target.name)}</h2><p class="ddesc">The player will be disconnected immediately and blocked from rejoining.</p></div>
        <div><label class="lbl">Reason</label><textarea class="input" data-reason maxlength="200" placeholder="e.g. using a cheat menu"></textarea></div>
        <div class="dialog-foot"><button class="btn outline" data-dlg="cancel">Cancel</button><button class="btn destructive" data-dlg="confirm">Ban player</button></div>`,
      kick: () => `<div><h2>Kick ${esc(target.name)}?</h2><p class="ddesc">The player will be disconnected from the server but can join again immediately.</p></div>
        <div><label class="lbl">Reason (optional)</label><textarea class="input" data-reason maxlength="200" placeholder="Shown to the player"></textarea></div>
        <div class="dialog-foot"><button class="btn outline" data-dlg="cancel">Cancel</button><button class="btn destructive" data-dlg="confirm">Kick player</button></div>`,
      unban: () => `<div><h2>Revoke ban?</h2><p class="ddesc">${esc(target.playerName)} will be able to join the server again. This action is logged.</p></div>
        <div class="dialog-foot"><button class="btn outline" data-dlg="cancel">Cancel</button><button class="btn" data-dlg="confirm">Unban</button></div>`,
    };
    setHtml($('.layer'), `<div class="dialog">${views[kind]()}</div>`);
    $('.layer').classList.add('on');
    const reason = $('[data-reason]');
    if (reason) setTimeout(() => reason.focus(), 30);
    syncStreams();
  }
  function confirmDialog() {
    const { kind, target } = state.dialog;
    const reasonEl = $('[data-reason]');
    const reason = reasonEl ? reasonEl.value.trim() : '';
    if (kind === 'ban' && !reason) { toast('Enter a reason for the ban', true); return; }
    closeOverlay();
    if (kind === 'ban') act('ban', target, { reason });
    else if (kind === 'kick') act('kick', target, reason ? { reason } : {});
    else if (kind === 'unban') act('unban', null, { banId: target.id });
  }

  /* ---------- action results ---------- */
  const ACTION_DONE = {
    goto: (n) => `Teleported to ${n}`,
    bring: (n) => `Brought ${n} to you`,
    freeze: (n) => `${n} is frozen`,
    unfreeze: (n) => `${n} can move again`,
    heal: (n) => `Healed ${n}`,
    kick: (n) => `${n} kicked`,
    ban: (n) => `${n} banned`,
    unban: () => 'Ban revoked',
  };
  const ACTION_ERRORS = {
    no_permission: 'You need the Manage bans permission for this',
    stale_target: 'That player is no longer online',
    self: 'Not possible on yourself',
    reason_required: 'Enter a reason',
    revive_unavailable: 'No revive event is set for this server',
    unban_failed: 'The ban could not be revoked',
    invalid_ban: 'Unknown ban',
    unavailable: 'Not available right now',
  };
  function onAction(m) {
    const pending = pendingActions.get(m.id);
    pendingActions.delete(m.id);
    const action = pending ? pending.action : m.action;
    const name = pending ? pending.name : '';
    if (!m.ok) { toast(ACTION_ERRORS[m.error] || 'The action failed', true); return; }
    if (action === 'spectate') { closePanel(); return; }
    const done = ACTION_DONE[action];
    if (done) toast(done(name));
    if (action === 'unban' || action === 'ban') { state.data.bans = null; if (visible('bans')) VIEWS.bans.load(); }
    // The button flips on the confirmation; the next roster (every 2 s) carries the same state.
    if ((action === 'freeze' || action === 'unfreeze') && pending && pending.target !== null) {
      const p = findPlayer(pending.target);
      if (p) {
        p.frozen = action === 'freeze';
        refreshPlayerView();
      }
    }
  }

  /* ---------- spectate bar ---------- */
  function renderSpec() {
    const bar = $('.spec');
    const spec = state.spectating;
    bar.classList.toggle('on', Boolean(spec));
    if (!spec) return;
    setHtml(bar, `
      ${avatar(spec.name || '?')}<div class="who"><small>Spectating</small><b>${esc(spec.name || `#${spec.target}`)}</b></div>
      <span class="vr"></span>
      <div class="stat"><small>Health</small><span class="progress"><b data-css="width:${clamp(num(spec.h), 0, 100)}%"></b></span></div>
      <div class="stat"><small>Armor</small><span class="progress"><b data-css="width:${clamp(num(spec.a), 0, 100)}%;background:var(--chart-3)"></b></span></div>
      <div class="stat"><small>Ping</small><b>${num(spec.p)} ms</b></div>
      <div class="stat"><small>Status</small><b>${STATUS_LABEL[spec.s] || '–'}</b></div>
      <span class="vr"></span>
      <span class="keyhint"><b>Q</b> / <b>E</b> switch</span>
      <span class="keyhint"><b>Backspace</b> stop</span>
      <span class="keyhint"><b>F10</b> panel</span>`);
  }
  function switchSpectate(dir) {
    if (!state.spectating) return;
    const list = state.players.filter((p) => p.id !== state.server.self).sort((a, b) => a.id - b.id);
    if (!list.length) return;
    const index = list.findIndex((p) => p.id === state.spectating.target);
    const next = list[(index + dir + list.length) % list.length];
    if (next && next.id !== state.spectating.target) act('spectate', next);
  }

  /* ---------- open / close ---------- */
  // Notifications belong to the open menu; closing it takes them along.
  function clearToasts() {
    const box = root && root.querySelector('.toasts');
    if (box) box.textContent = '';
  }
  function closePanel() {
    if (!state.open) return;
    state.open = false;
    clearToasts();
    closeOverlay();
    root.querySelector('.win').classList.add('closed');
    syncStreams();
    post('close');
  }
  // The same Discord picture the Panel sidebar shows (User.image), straight from Discord's CDN; the
  // initials stay underneath and remain if the picture does not load.
  const AVATAR_URL = /^https:\/\/cdn\.discordapp\.com\/(?:avatars\/\d{15,21}\/[A-Za-z0-9_]{1,64}|embed\/avatars\/\d{1,2})\.(?:png|jpe?g|webp|gif)$/;
  function renderAdminAvatar() {
    const box = $('[data-adminavatar]');
    const url = typeof state.admin.avatar === 'string' && AVATAR_URL.test(state.admin.avatar) ? state.admin.avatar : null;
    setHtml(box, esc(initials(state.admin.name)));
    box.classList.toggle('pic', Boolean(url));
    if (!url) return;
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => { img.remove(); box.classList.remove('pic'); });
    img.src = url;
    box.append(img);
  }
  function onState(token, m) {
    state.token = token;
    state.admin = Object.assign({ name: 'Admin', bans: false, reasons: false }, m.admin || {});
    state.server = Object.assign({ name: 'FiveM Server', version: '', maxPlayers: 0, self: 0 }, m.server || {});
    build();
    state.open = true;
    $('[data-servername]').textContent = state.server.name;
    $('[data-servernav]').textContent = state.server.name;
    $('[data-serverversion]').textContent = state.server.version ? `Wails v${state.server.version}` : 'Wails';
    $('[data-adminname]').textContent = state.admin.name;
    $('[data-adminrole]').textContent = state.admin.reasons ? 'Admin' : state.admin.bans ? 'Moderator' : 'Staff';
    renderAdminAvatar();
    root.querySelector('.win').classList.remove('closed');
    state.data = { stats: null, logs: {}, bans: null, history: null, globe: null, lookup: null };
    state.fetchedAt = {};
    query('stats');
    setView(state.view);
  }
  function onRoster(m) {
    if (!state.rosterParts || state.rosterParts.seq !== m.seq) state.rosterParts = { seq: m.seq, parts: [], got: 0, total: m.parts };
    const parts = state.rosterParts;
    if (!parts.parts[m.part - 1]) { parts.parts[m.part - 1] = Array.isArray(m.players) ? m.players : []; parts.got += 1; }
    if (parts.got < parts.total) return;
    state.players = [].concat(...parts.parts).map(mapRosterEntry).filter((p) => p.id > 0).sort((a, b) => a.id - b.id);
    state.rosterParts = null;
    if (!state.open) return;
    if (visible('players') && state.playersTab === 'live') VIEWS.players.render();
    if (visible('map')) VIEWS.map.refresh();
    if (visible('multistream')) VIEWS.multistream.refresh();
    if (visible('overview')) VIEWS.overview.render();
    refreshPlayerView();
    syncStreams();
  }
  function onResult(m) {
    const pending = pendingQueries.get(m.id);
    pendingQueries.delete(m.id);
    const params = pending ? pending.params : {};
    if (!m.ok) {
      if (m.error === 'ingame_unsupported') toast('The Panel does not answer yet, try again in a moment', true);
      else if (m.error === 'busy') toast('Too many requests, slow down for a moment', true);
      else if (m.kind === 'lookup') { state.data.lookup = { players: [] }; if (visible('lookup')) VIEWS.lookup.render(); }
      return;
    }
    const data = m.data || {};
    if (m.kind === 'stats') {
      state.data.stats = data;
      if (visible('overview')) VIEWS.overview.render();
      if (visible('players')) descOf('players').textContent = `${num(data.knownPlayers)} known players`;
    } else if (m.kind === 'logs') {
      state.data.logs[params.severity || 'all'] = Array.isArray(data.logs) ? data.logs : [];
      if (visible('logs')) VIEWS.logs.render();
      if (visible('overview')) VIEWS.overview.render();
    } else if (m.kind === 'bans') {
      if ((params.query || '') !== state.banQuery.trim()) return;
      state.data.bans = { bans: Array.isArray(data.bans) ? data.bans : [], active: num(data.active) };
      if (visible('bans')) VIEWS.bans.render();
    } else if (m.kind === 'history') {
      if ((params.query || '') !== state.historyQuery.trim()) return;
      state.data.history = Array.isArray(data.players) ? data.players : [];
      if (visible('players') && state.playersTab === 'history') VIEWS.players.render();
    } else if (m.kind === 'globe') {
      state.data.globe = { players: Array.isArray(data.players) ? data.players : [], joins24h: data.joins24h };
      if (visible('globe')) VIEWS.globe.render();
    } else if (m.kind === 'lookup') {
      if (!state.luTarget || params.query !== state.luTarget.query) return;
      state.data.lookup = { players: Array.isArray(data.players) ? data.players : [] };
      if (visible('lookup')) VIEWS.lookup.render();
    }
  }
  function onShot(m) {
    if (typeof m.jpeg !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(m.jpeg)) return;
    SHOTS.set(m.id, { at: m.at, url: `data:image/jpeg;base64,${m.jpeg}` });
    const button = root && root.querySelector(`[data-shot="${m.id}"]`);
    if (!button) return;
    let img = button.querySelector('img');
    if (!img) {
      const empty = button.querySelector('.shot-empty');
      if (empty) empty.remove();
      img = document.createElement('img');
      img.alt = '';
      button.prepend(img);
    }
    img.src = SHOTS.get(m.id).url;
  }

  function onMessage(token, m) {
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'state') { if (m.ok) onState(token, m); return; }
    if (m.t === 'denied') {
      build();
      toast(m.reason === 'no_access' ? 'You have no access to the Wails panel' : 'The Wails panel is not available yet', true, true);
      return;
    }
    if (!root) return;
    if (token && token !== state.token) state.token = token;
    if (m.t === 'hide' || m.t === 'closed') {
      state.open = false;
      clearToasts();
      closeOverlay();
      root.querySelector('.win').classList.add('closed');
      syncStreams();
      if (m.reason === 'revoked') toast('Your access to the Wails panel was removed', true, true);
      return;
    }
    if (m.t === 'roster') return onRoster(m);
    if (m.t === 'result') return onResult(m);
    if (m.t === 'action') return onAction(m);
    if (m.t === 'shot') return onShot(m);
    if (m.t === 'stream') return onStreamMessage(m);
    if (m.t === 'spectate') {
      if (m.on) {
        state.spectating = Object.assign(state.spectating && state.spectating.target === m.target ? state.spectating : {}, { target: m.target, name: m.name || (findPlayer(m.target) || {}).name });
      } else {
        state.spectating = null;
        if (m.reason === 'not_streamed') toast('Could not reach that player, try again', true, true);
        if (m.reason === 'target_left') toast('The player left, spectate stopped', true, true);
      }
      renderSpec();
      return;
    }
    if (m.t === 'spectate_pos') {
      if (state.spectating && state.spectating.target === m.target) {
        Object.assign(state.spectating, { name: m.n || state.spectating.name, h: m.h, a: m.a, p: m.p, s: m.s });
        renderSpec();
      }
      return;
    }
    if (m.t === 'spectate_switch') switchSpectate(m.dir === -1 ? -1 : 1);
  }

  /* ---------- build ---------- */
  let scale = 1;
  const sceneScale = () => scale;
  function applyScale() {
    if (!root) return;
    scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080) || 1;
    root.style.transform = `scale(${scale})`;
    root.style.left = `${Math.max(0, (window.innerWidth - 1920 * scale) / 2)}px`;
    root.style.top = `${Math.max(0, (window.innerHeight - 1080 * scale) / 2)}px`;
    if (visible('globe')) VIEWS.globe.invalidate();
  }

  function build() {
    if (root || !document.body) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(WIG_CSS);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } catch (error) {
      return;
    }
    root = document.createElement('div');
    root.id = 'wig';
    setHtml(root, `
      <section class="win closed" aria-label="Wails admin">
        <aside class="side">
          <div class="side-head"><img class="logo" src="${ASSET_BASE}/brand/wails-logo.png" alt=""><div><b>Wails Panel</b><small>In-game</small></div></div>
          <div class="side-group">
            <div class="side-label trunc" data-servernav>Server</div>
            <nav class="nav"></nav>
          </div>
          <div class="side-foot">
            <div class="nav-user"><span class="user-avatar" data-adminavatar>?</span><div class="grow"><b class="trunc" data-adminname>Admin</b><small class="trunc" data-adminrole>Staff</small></div></div>
          </div>
        </aside>
        <main class="main">
          <div class="server-bar">
            <div class="trunc"><h1 class="page-title" data-servername>Server</h1><p data-serverversion>Wails</p></div>
            <div class="bar-right">
              <span class="badge b-emerald">Online</span>
              <button class="btn ghost icon-sm" data-close-panel="1" title="Close (F10)">${icon('x')}</button>
            </div>
          </div>
          <div class="views"></div>
        </main>
        <div class="layer"></div>
      </section>
      <div class="spec"></div>
      <div class="toasts"></div>`);
    document.body.appendChild(root);
    NAV.forEach(([key]) => VIEWS[key].init());
    applyScale();
    window.addEventListener('resize', applyScale);
    root.addEventListener('click', onClick);
    root.querySelector('.layer').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeOverlay(); });
    document.addEventListener('keydown', onKey);
    setInterval(tick, 1000);
  }

  function onClick(event) {
    if (!event.target.closest('.popover') && !event.target.closest('[data-stats]')) root.querySelectorAll('.popover').forEach((el) => el.remove());
    const t = event.target.closest('button, a, tr, li, label, [data-open-player], [data-blip], [data-country], [data-gl-pick]');
    if (!t) return;
    const d = t.dataset;
    if (d.closePanel) return closePanel();
    if (d.nav) return setView(d.nav);
    if (d.closeDialog) return closeOverlay();
    if (d.dlg) return d.dlg === 'confirm' ? confirmDialog() : closeOverlay();
    if (d.stats) return statsPopover(findPlayer(d.stats), t);
    if (d.banPlayer) { event.stopPropagation(); if (state.admin.bans) openDialog('ban', findPlayer(d.banPlayer)); return; }
    if (d.kickPlayer) return openDialog('kick', findPlayer(d.kickPlayer));
    if (d.openPlayer) return openPlayerView(d.openPlayer);
    if (d.spectate) { const p = findPlayer(d.spectate); if (p) act('spectate', p); return; }
    if (d.goto) { const p = findPlayer(d.goto); if (p) act('goto', p); return; }
    if (d.bring) { const p = findPlayer(d.bring); if (p) act('bring', p); return; }
    if (d.freeze) { const p = findPlayer(d.freeze); if (p) act(p.frozen ? 'unfreeze' : 'freeze', p); return; }
    if (d.heal) { const p = findPlayer(d.heal); if (p) act('heal', p); return; }
    if (d.copy) { const copied = copyText(d.copy); toast(copied ? 'Copied' : 'Could not copy', !copied); return; }
    if (d.ptab) { state.playersTab = d.ptab; body('players').innerHTML = ''; VIEWS.players.load(); return VIEWS.players.render(); }
    if (d.vmode) { state.viewMode = d.vmode; return VIEWS.players.render(); }
    if (d.msToggle) {
      event.preventDefault();
      if (t.classList.contains('off')) return toast(`Only ${MAX_WATCH} streams can run at once, close one first`, true);
      const id = Number(d.msToggle);
      state.watch = state.watch.includes(id) ? state.watch.filter((x) => x !== id) : state.watch.concat(id);
      return VIEWS.multistream.render();
    }
    if (d.streamRetry) { const id = Number(d.streamRetry); const entry = STREAMS.get(id); if (entry) stopStream(id, entry); return syncStreams(); }
    if (d.banOpen) return VIEWS.bans.sheet(d.banOpen);
    if (d.unban) {
      event.stopPropagation();
      if (!state.admin.bans) return;
      const b = state.data.bans && state.data.bans.bans.find((x) => x.id === d.unban);
      return openDialog('unban', b || { id: d.unban, playerName: 'This player' });
    }
    if (d.logTab) { state.logTab = d.logTab; VIEWS.logs.load(); return VIEWS.logs.render(); }
    if (d.luPick) { state.luQuery = d.luName; $('[data-luinput]').value = d.luName; return VIEWS.lookup.search(d.luPick, d.luName); }
    if (d.lookupLicense) { closeOverlay(); setView('lookup'); $('[data-luinput]').value = d.lookupName || d.lookupLicense; state.luQuery = $('[data-luinput]').value; return VIEWS.lookup.search(d.lookupLicense, d.lookupName); }
    if (d.blip) return VIEWS.map.select(Number(d.blip), Boolean(d.center));
    if (d.mapClose) return VIEWS.map.select(null);
    if (d.mapStyle) { MAP.style = d.mapStyle; return VIEWS.map.tiles(); }
    if (d.zoom) return VIEWS.map.zoom(Number(d.zoom));
    if (d.mapShow) { const p = findPlayer(d.mapShow); closeOverlay(); setView('map'); if (p) requestAnimationFrame(() => VIEWS.map.select(p.id, true)); return; }
    if (d.country) return VIEWS.globe.focusCountry(d.country);
    if (d.dockBack === 'globe') return VIEWS.globe.closeDock();
    if (d.glZoom) {
      if (d.glZoom === 'home') VIEWS.globe.flyTo(35, 10, 1);
      else { GLOBE.zoom = clamp(GLOBE.zoom * (d.glZoom === 'in' ? 1.4 : 1 / 1.4), 0.8, 7); VIEWS.globe.invalidate(); }
      return;
    }
    if (d.glFold) { GLOBE.feedFolded = !GLOBE.feedFolded; return VIEWS.globe.feed(); }
    if (d.glPick) { const g = globePlayers().find((p) => p.license === d.glPick); if (g) VIEWS.globe.select(g); }
  }

  function onKey(e) {
    if (!state.open) return;
    if (e.key === 'F10') { e.preventDefault(); return closePanel(); }
    if (e.key !== 'Escape') return;
    const typing = e.target && e.target.matches && e.target.matches('input, textarea');
    if (root.querySelector('.popover')) return root.querySelectorAll('.popover').forEach((el) => el.remove());
    if (state.dialog) return closeOverlay();
    if (typing) return e.target.blur();
    if (state.view === 'map' && MAP.selected !== null) return VIEWS.map.select(null);
    if (state.view === 'globe' && GLOBE.selected) return VIEWS.globe.closeDock();
    return closePanel();
  }

  // The "?" on a stream: the player's own record, from the same lookup the Lookup page uses.
  function statsPopover(p, anchor) {
    if (!p) return;
    root.querySelectorAll('.popover').forEach((el) => el.remove());
    const k = sceneScale();
    const card = anchor.closest('.card') || anchor;
    const box = card.getBoundingClientRect();
    const wbox = root.querySelector('.win').getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = 'popover';
    pop.dataset.license = p.license;
    pop.style.left = `${Math.min((box.left - wbox.left) / k, wbox.width / k - 372)}px`;
    pop.style.top = `${Math.min((box.bottom - wbox.top) / k + 6, wbox.height / k - 340)}px`;
    setHtml(pop, `<div class="pop-top"><h4 class="trunc">${esc(p.name)}</h4><button class="btn ghost icon-sm" data-close-pop="1">${icon('x', 'sm')}</button></div><div class="pop-box">${icon('loader', 'spin')} Loading</div>`);
    root.querySelector('.win').append(pop);
    pop.querySelector('[data-close-pop]').addEventListener('click', () => pop.remove());
    requestId += 1;
    const id = requestId;
    pendingQueries.set(id, { kind: 'lookup', params: { query: p.license, popover: true } });
    post('query', { id, kind: 'lookup', query: p.license });
    popoverRequests.set(id, pop);
  }
  const popoverRequests = new Map();
  function fillPopover(id, m) {
    const pop = popoverRequests.get(id);
    popoverRequests.delete(id);
    if (!pop || !pop.isConnected) return;
    const record = m.ok && m.data && Array.isArray(m.data.players) ? m.data.players.find((r) => r.license === pop.dataset.license) : null;
    const name = pop.querySelector('h4').textContent;
    if (!record) {
      setHtml(pop.querySelector('.pop-box'), 'No record found.');
      return;
    }
    const active = record.bans.filter((b) => b.active);
    setHtml(pop, `
      <div class="pop-top"><h4 class="trunc">${esc(name)}</h4><button class="btn ghost icon-sm" data-close-pop="1">${icon('x', 'sm')}</button></div>
      <div class="pop-grid">
        <div><p class="sec-label m0">Bans here</p><span class="pop-val">${record.bans.length}</span></div>
        <div><p class="sec-label m0">Playtime here</p><span class="pop-val small">${playtime(record.playTimeMinutes)}</span></div>
        <div><p class="sec-label m0">Player status</p><span class="badge ${active.length ? 'b-primary' : 'b-emerald'} mt6">${active.length ? 'Banned' : 'Clean'}</span></div>
      </div>
      <div><p class="sec-label mb6">Note</p><div class="pop-box ${record.note ? 'fg' : ''}">${record.note ? esc(record.note) : 'No note yet.'}</div></div>
      <div><p class="sec-label mb6">Bans</p><div class="pop-box">${record.bans.length ? record.bans.map((b) => `${esc(b.detectionType)}, ${fmtDate(b.bannedAt)}${b.active ? '' : ' (revoked)'}`).join('<br>') : 'No Wails bans on this server.'}</div></div>`);
    pop.querySelector('[data-close-pop]').addEventListener('click', () => pop.remove());
  }

  /* ---------- periodic work ---------- */
  let shotsAt = 0;
  function tick() {
    if (!state.open) return;
    const now = Date.now();
    const age = (kind) => now - (state.fetchedAt[kind] || 0);
    if (visible('overview') && age('stats') > 30000) { query('stats'); query('logs', { severity: 'all' }); }
    if (visible('logs') && age('logs') > 10000) VIEWS.logs.load();
    if (visible('globe') && age('globe') > 15000) VIEWS.globe.load();
    if (visible('players') && state.playersTab === 'live' && state.viewMode === 'cards' && now - shotsAt > 10000) {
      shotsAt = now;
      const ids = VIEWS.players.visibleCardIds().map((id) => ({ id, at: SHOTS.has(id) ? SHOTS.get(id).at : undefined }));
      if (ids.length) post('shots', { ids });
    }
    for (const id of SHOTS.keys()) if (!findPlayer(id)) SHOTS.delete(id);
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.type !== 'wails_ingame' || !message.data) return;
    const m = message.data;
    if (m.t === 'result' && popoverRequests.has(m.id)) {
      pendingQueries.delete(m.id);
      fillPopover(m.id, m);
      return;
    }
    onMessage(typeof message.token === 'string' ? message.token : null, m);
  });
})();
// === WAILS INGAME ADMIN PANEL (browser) END ===
