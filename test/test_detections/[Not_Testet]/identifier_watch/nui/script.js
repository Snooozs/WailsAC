// identifier_watch (NUI): liest, was ein Browser-Fingerabdruck ueblicherweise ausmacht, und schickt
// es alle paar Sekunden an client/client.lua. Dort wird verglichen. Reine Beobachtung.
//
// Aendert sich ein Feld bei laufendem Spiel, hat sich Hardware, Treiber, Anzeige oder der gespeicherte
// Zustand der NUI geaendert -- genau das, was ein HWID-Spoofer oder Cleaner anfasst. `pageLoadId`
// ist bewusst kein Identifier: er wechselt, wenn die NUI-Seite neu geladen wird.
(function () {
  'use strict';

  const RESOURCE = typeof GetParentResourceName === 'function'
    ? GetParentResourceName()
    : 'identifier_watch';
  const STORAGE_KEY = 'identifier_watch:id';
  const SEND_INTERVAL_MS = 3000;

  function randomHex(bytes) {
    const buffer = new Uint8Array(bytes);
    crypto.getRandomValues(buffer);
    return Array.from(buffer, (value) => value.toString(16).padStart(2, '0')).join('');
  }

  // FNV-1a, 32 Bit: genuegt, um zwei Canvas-Ausgaben zu vergleichen.
  function hash(text) {
    let value = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      value ^= text.charCodeAt(index);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, '0');
  }

  function storedId() {
    try {
      let value = localStorage.getItem(STORAGE_KEY);
      if (!value) {
        value = randomHex(16);
        localStorage.setItem(STORAGE_KEY, value);
      }
      return value;
    } catch (_) {
      return 'unavailable';
    }
  }

  function webgl() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) return { vendor: 'none', renderer: 'none' };
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        vendor: String(gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR)),
        renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
      };
    } catch (_) {
      return { vendor: 'error', renderer: 'error' };
    }
  }

  function canvasHash() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 220;
      canvas.height = 40;
      const context = canvas.getContext('2d');
      context.textBaseline = 'top';
      context.font = '16px Arial';
      context.fillStyle = '#f60';
      context.fillRect(10, 5, 90, 25);
      context.fillStyle = '#069';
      context.fillText('identifier_watch 0123456789', 4, 10);
      context.strokeStyle = 'rgba(102, 204, 0, 0.7)';
      context.arc(150, 20, 12, 0, Math.PI * 2);
      context.stroke();
      return hash(canvas.toDataURL());
    } catch (_) {
      return 'error';
    }
  }

  const pageLoadId = randomHex(8);
  const identity = storedId();

  function collect() {
    const gl = webgl();
    return {
      pageLoadId,
      storageId: identity,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      language: navigator.language,
      cores: navigator.hardwareConcurrency,
      memory: navigator.deviceMemory === undefined ? 'n/a' : navigator.deviceMemory,
      screen: `${screen.width}x${screen.height}x${screen.colorDepth}@${window.devicePixelRatio}`,
      timezone: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone || 'n/a',
      tzOffset: new Date().getTimezoneOffset(),
      glVendor: gl.vendor,
      glRenderer: gl.renderer,
      canvas: canvasHash(),
    };
  }

  function send() {
    fetch(`https://${RESOURCE}/fp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(collect()),
    }).catch(() => {});
  }

  send();
  setInterval(send, SEND_INTERVAL_MS);
})();
