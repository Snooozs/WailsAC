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

  // Genau ein WebGL-Kontext fuer die ganze Lebensdauer der Seite. Die erste Fassung legte bei jeder
  // Messung (alle 3 s) einen neuen an und gab ihn nie frei: nach 16 Stueck meldete Chromium "Too
  // many active WebGL contexts. Oldest context will be lost" und verwarf Kontexte, auch fremde.
  // Der eine Kontext hier ist zugleich eine Messung: wird er von aussen verworfen, weil im selben
  // Prozess zu viele Kontexte entstehen, feuert `webglcontextlost`. Er wird bewusst NICHT neu
  // angelegt -- ein Neuanlegen wuerde seinerseits den aeltesten fremden Kontext verdraengen.
  const glState = { canvas: null, gl: null, vendor: 'none', renderer: 'none', lostCount: 0, tried: false };

  function ensureWebgl() {
    if (glState.tried) return;
    glState.tried = true;
    try {
      glState.canvas = document.createElement('canvas');
      glState.canvas.addEventListener('webglcontextlost', () => { glState.lostCount += 1; });
      glState.gl = glState.canvas.getContext('webgl') || glState.canvas.getContext('experimental-webgl');
    } catch (_) {
      glState.gl = null;
      glState.vendor = 'error';
      glState.renderer = 'error';
    }
  }

  function webgl() {
    ensureWebgl();
    const gl = glState.gl;
    if (!gl) return { state: 'none', lost: glState.lostCount };
    let state = 'ok';
    try { state = gl.isContextLost() ? 'lost' : 'ok'; } catch (_) { state = 'error'; }
    // Auf einem verlorenen Kontext liefert getParameter null; der letzte gute Wert bleibt stehen,
    // damit der Verlust als genau eine Aenderung (glState) erscheint und nicht als drei.
    if (state === 'ok') {
      try {
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        const vendor = gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR);
        const renderer = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
        if (vendor !== null) glState.vendor = String(vendor);
        if (renderer !== null) glState.renderer = String(renderer);
      } catch (_) {}
    }
    return { state, lost: glState.lostCount };
  }

  const scratch = document.createElement('canvas');

  function canvasHash() {
    try {
      const canvas = scratch;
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
      glVendor: glState.vendor,
      glRenderer: glState.renderer,
      glState: gl.state,
      glLostCount: gl.lost,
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
