// Wails transport v2 browser half. Loaded before ui.js so its NUI message listener and WebCrypto
// queue exist before client.lua receives wails:init. The raw bootstrap secret is imported into
// non-extractable CryptoKeys and the temporary byte array is cleared immediately afterwards.
(function () {
  'use strict';

  const PROTOCOL_VERSION = 2;
  const MAX_UINT64 = (1n << 64n) - 1n;
  const REPLAY_BITS = 64n;
  const REPLAY_MASK = (1n << REPLAY_BITS) - 1n;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });

  let session = null;
  let generation = 0;
  let controlQueue = Promise.resolve();
  const sendQueues = { critical: [], normal: [], bulk: [] };
  let sendPumpRunning = false;
  let lastStatusAt = 0;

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
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${name}_http_${response.status}`);
    const result = await response.json().catch(() => ({}));
    if (result && result.success === false) throw new Error(result.error || `${name}_rejected`);
    return result;
  }

  function reportStatus(code, detail) {
    const now = Date.now();
    if (now - lastStatusAt < 2000) return;
    lastStatusAt = now;
    nuiCallback('secure_transport_status', { code: String(code).slice(0, 64), detail: String(detail || '').slice(0, 160) }).catch(() => {});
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
    const active = session;
    if (!active) throw new Error('not_initialized');
    if (!data || typeof data.messageType !== 'string' || !/^[a-z0-9_:-]{1,64}$/.test(data.messageType)) {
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
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      active.c2sKey,
      paddedMessage(data.messageType, data.payload),
    ));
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
    await nuiCallback('secure_transport_packet', {
      sessionId: active.id,
      eventName: active.c2sLanes[laneIndex],
      frameJson,
    });
  }

  async function decryptControl(data) {
    const active = session;
    if (!active || !data || !Number.isInteger(data.lane) || data.lane < 1 || data.lane > active.s2cLanes.length) {
      throw new Error('invalid_control_route');
    }
    const laneIndex = data.lane - 1;
    const frame = JSON.parse(data.frameJson);
    if (!frame || frame.v !== PROTOCOL_VERSION || frame.sid !== active.id || frame.e !== active.epoch || frame.l !== laneIndex) {
      throw new Error('control_session_mismatch');
    }
    const sequence = parseSequence(frame.q);
    if (!canAccept(active.s2cReplay, sequence)) throw new Error('control_replay');
    const iv = base64ToBytes(frame.i);
    const expectedIv = ivFor(active.s2cPrefix, sequence);
    if (iv.length !== expectedIv.length || !iv.every((value, index) => value === expectedIv[index])) throw new Error('control_iv');
    const ciphertext = base64ToBytes(frame.c);
    const aad = buildAad(active.id, active.epoch, sequence.toString(), laneIndex);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      active.s2cKey,
      ciphertext,
    );
    const message = JSON.parse(decoder.decode(plaintext));
    if (!message || typeof message.t !== 'string' || message.b === null || typeof message.b !== 'object') {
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
    controlQueue = controlQueue
      .then(operation)
      .catch((error) => reportStatus(statusCode, error && error.message ? error.message : String(error)));
  }

  function enqueueSend(data) {
    const priority = data && data.priority === 'critical'
      ? 'critical'
      : data && data.priority === 'bulk'
        ? 'bulk'
        : 'normal';
    sendQueues[priority].push(data);
    pumpSends();
  }

  async function pumpSends() {
    if (sendPumpRunning) return;
    sendPumpRunning = true;
    try {
      while (sendQueues.critical.length || sendQueues.normal.length || sendQueues.bulk.length) {
        const data = sendQueues.critical.shift() || sendQueues.normal.shift() || sendQueues.bulk.shift();
        try {
          // An init message posted before this send may still be deriving its CryptoKeys.
          await controlQueue;
          await sendEncrypted(data);
        } catch (error) {
          reportStatus('send_failed', error && error.message ? error.message : String(error));
        }
      }
    } finally {
      sendPumpRunning = false;
      if (sendQueues.critical.length || sendQueues.normal.length || sendQueues.bulk.length) pumpSends();
    }
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'secure_transport_init') {
      enqueueControl(() => initialize(message.data && message.data.configJson), 'init_failed');
    } else if (message.type === 'secure_transport_send') {
      enqueueSend(message.data);
    } else if (message.type === 'secure_transport_control') {
      enqueueControl(() => decryptControl(message.data), 'control_failed');
    }
  });

  // Lua may receive wails:init before this page has installed the listener above. Announce the
  // actual readiness point so client.lua can post (or re-post after a NUI reload) the cached config.
  nuiCallback('secure_transport_browser_ready', {}).catch((error) => {
    reportStatus('browser_ready_failed', error && error.message ? error.message : String(error));
  });
})();
