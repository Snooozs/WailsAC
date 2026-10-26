// Local stand-in for client.lua and server.lua: answers the in-game panel's NUI requests with made-up
// data, so Wails/web/ui.js can be checked in a browser. Streams are real WebRTC from a canvas.
(function () {
  'use strict';
  window.GetParentResourceName = () => 'Wails';
  const TOKEN = 'harnesstoken';
  const realFetch = window.fetch.bind(window);
  const send = (data, token = TOKEN) => window.postMessage({ type: 'wails_ingame', token, data }, '*');
  const later = (ms, fn) => setTimeout(fn, ms);

  let seed = 26102026;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[int(0, 15)]).join('');
  const NAMES = ['Snoozs', 'Lena Hoffmann', 'Jonas Weber', 'Carlos Mendez', 'Tyrone Jackson', 'Sofia Rossi', 'Kuruma_King', 'Emma Schulz',
    'Dimitri Volkov', 'Ayla Yilmaz', 'Mike Rivers', 'Marco Bianchi', 'Nico Fischer', 'NightOwl', 'Mia Wagner', 'Jamal Carter',
    'Elif Demir', 'Finn Becker', 'Hannah Klein', 'Viktor Petrov', 'Lara Neumann', 'Diego Alvarez', 'Tom Krüger', 'Selin Kaya'];
  const WEAPONS = [2725352035, 453432689, 2210333304, 736523883, 487013001];
  const players = NAMES.map((name, index) => {
    const dead = name === 'Tom Krüger';
    const inVehicle = !dead && rnd() < 0.25;
    return {
      id: index + 1 + (index > 3 ? 3 : 0), n: name, l: `license:${hex(40)}`, e: int(1, 900),
      s: dead ? 'DEAD' : inVehicle ? 'IN_VEHICLE' : 'ON_FOOT', h: dead ? 0 : int(40, 100), a: int(0, 100), p: int(14, 120), f: int(55, 170),
      sp: rnd() * 6, w: inVehicle ? null : pick(WEAPONS), am: int(10, 240), v: inVehicle ? { m: 3078201489, sp: int(4, 38), h: int(600, 1000) } : null,
      x: int(-1700, 1200), y: int(-2600, 400), z: int(20, 60), hd: int(0, 359), t: int(60, 9000) * 1000,
    };
  });
  const self = players[0];
  const COUNTRIES = { DE: [52.5, 13.4], AT: [48.2, 16.4], NL: [52.4, 4.9], PL: [52.2, 21.0], TR: [41.0, 29.0], GB: [51.5, -0.1], US: [40.7, -74.0], FR: [48.9, 2.35] };
  const geo = players.map((p) => {
    const code = pick(Object.keys(COUNTRIES));
    const [lat, lon] = COUNTRIES[code];
    return { license: p.l, name: p.n, country: code, lat: lat + (rnd() - 0.5), lon: lon + (rnd() - 0.5), vpn: rnd() < 0.08, joinedAt: Date.now() - int(1, 200) * 60000, recent: rnd() < 0.25, online: true, serverId: p.id };
  });
  const bans = ['NoClip', 'AntiWeaponSpawner', 'Teleport', 'Manuell', 'AimBot'].map((det, i) => ({
    id: `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`, playerName: ['Rico Santos', 'Jason_Pr0', 'Samir Aziz', 'Ronny_RP', 'Kevin Lutz'][i],
    playerLicense: `license:${hex(40)}`, detectionType: det, reason: det === 'Manuell' ? 'In-game ban by Lena Hoffmann: fail RP' : `Automated detection: ${det}`,
    bannedBy: 'Wails Anticheat', bannedAt: new Date(Date.now() - (i + 1) * 3600e3).toISOString(), expiresAt: null, evidence: det !== 'Manuell',
    identifiers: [{ type: 'license', value: `license:${hex(40)}` }, { type: 'discord', value: `discord:${int(1e17, 9e17)}` }],
  }));
  const logs = Array.from({ length: 40 }, (_, i) => {
    const p = pick(players);
    const kinds = [['info', 'Connection', `${p.n} connected`], ['warning', 'Heartbeat', `Heartbeat from ${p.n} arrived late`], ['detection', 'AntiLongRangeHits', `Hit from ${p.n} cancelled`], ['critical', 'Ban', `${p.n} banned (NoClip)`]];
    const [severity, category, message] = pick(kinds);
    return { severity, category, message, playerName: p.n, at: new Date(Date.now() - i * 90e3).toISOString() };
  });

  function canvasStream(label) {
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 360;
    const ctx = canvas.getContext('2d');
    let t = 0;
    setInterval(() => {
      t += 1;
      const g = ctx.createLinearGradient(0, 0, 640, 360);
      g.addColorStop(0, `hsl(${(t * 2) % 360},45%,22%)`);
      g.addColorStop(1, '#0b0607');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 28px sans-serif'; ctx.fillText(label, 24, 56);
      ctx.fillText(new Date().toLocaleTimeString(), 24, 100);
    }, 66);
    return canvas.captureStream(15);
  }
  function jpeg(label) {
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 270;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = `hsl(${int(0, 360)},35%,25%)`; ctx.fillRect(0, 0, 480, 270);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 22px sans-serif'; ctx.fillText(label, 16, 40);
    return canvas.toDataURL('image/jpeg', 0.6).split(',')[1];
  }

  const senders = new Map();
  const remoteCandidates = new Map();
  function drainCandidates(streamId) {
    const pc = senders.get(streamId);
    if (!pc || !pc.remoteDescription) return;
    const queue = remoteCandidates.get(streamId) || [];
    remoteCandidates.set(streamId, []);
    queue.forEach((candidate) => pc.addIceCandidate(candidate).catch(() => {}));
  }
  async function answerOffer(streamId, offer, label) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    senders.set(streamId, pc);
    canvasStream(label).getTracks().forEach((track) => pc.addTrack(track));
    await pc.setRemoteDescription(offer);
    drainCandidates(streamId);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await new Promise((resolve) => { if (pc.iceGatheringState === 'complete') resolve(); else pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && resolve(); setTimeout(resolve, 1500); });
    send({ t: 'stream', ev: 'answer', streamId, answer: { type: 'answer', sdp: pc.localDescription.sdp } });
  }

  const issued = new Map();
  function handle(body) {
    const op = body.op;
    if (op === 'query') {
      const data = {
        stats: { knownPlayers: 2365, activeBans: 41, bans24h: 3, joins24h: 214, activity: Array.from({ length: 30 }, (_, i) => ({ day: new Date(Date.now() - (29 - i) * 864e5).toISOString().slice(0, 10), players: int(18, 60), bans: int(0, 4) })) },
        logs: { logs: logs.filter((l) => !body.severity || body.severity === 'all' || l.severity === body.severity) },
        bans: { bans: bans.filter((b) => !body.query || `${b.playerName} ${b.detectionType}`.toLowerCase().includes(body.query.toLowerCase())), active: 41 },
        globe: { players: geo, joins24h: 214 },
        history: { players: players.map((p) => ({ name: p.n, license: p.l, playTimeMinutes: int(30, 9000), firstJoin: new Date(Date.now() - int(2, 90) * 864e5).toISOString(), lastJoin: new Date().toISOString(), banned: false })) },
        lookup: { players: players.filter((p) => p.n.toLowerCase().includes(String(body.query).toLowerCase()) || p.l === body.query).slice(0, 8).map((p) => ({
          name: p.n, license: p.l, identifiers: [{ type: 'license', value: p.l }, { type: 'discord', value: `discord:${int(1e17, 9e17)}` }, { type: 'steam', value: `steam:11000010${hex(7)}` }, { type: 'fivem', value: `fivem:${int(1e6, 9e6)}` }],
          firstJoin: new Date(Date.now() - 40 * 864e5).toISOString(), lastJoin: new Date().toISOString(), playTimeMinutes: int(100, 9000), bans: [], note: p.n === 'Mike Rivers' ? 'Warned for VDM at Legion Square.' : null,
        })) },
      }[body.kind];
      later(150, () => send({ t: 'result', id: body.id, kind: body.kind, ok: true, data }));
    } else if (op === 'action') {
      later(120, () => {
        const target = players.find((p) => p.id === body.target);
        if (target && body.action === 'freeze') target.fr = true;
        if (target && body.action === 'unfreeze') delete target.fr;
        send({ t: 'action', id: body.id, action: body.action, ok: true });
        if (body.action === 'spectate') later(200, () => send({ t: 'spectate', on: true, target: body.target, name: (players.find((p) => p.id === body.target) || {}).n }));
      });
    } else if (op === 'shots') {
      body.ids.forEach((entry, i) => later(60 * i, () => {
        const p = players.find((x) => x.id === entry.id);
        if (p) send({ t: 'shot', id: p.id, e: p.e, at: Date.now(), jpeg: jpeg(p.n) });
      }));
    } else if (op === 'stream_start') {
      const streamId = crypto.randomUUID();
      const p = players.find((x) => x.id === body.target);
      issued.set(streamId, p ? p.n : '?');
      later(80, () => send({ t: 'stream', ev: 'issued', ref: body.ref, streamId, target: body.target, iceServers: [] }));
      later(400, () => send({ t: 'stream', ev: 'stream_started', streamId, target: body.target }));
    } else if (op === 'stream_offer') {
      answerOffer(body.streamId, body.offer, issued.get(body.streamId) || '?');
    } else if (op === 'stream_ice') {
      const queue = remoteCandidates.get(body.streamId) || [];
      queue.push(...body.candidates);
      remoteCandidates.set(body.streamId, queue);
      window.__harnessIce = (window.__harnessIce || 0) + body.candidates.length;
      drainCandidates(body.streamId);
    } else if (op === 'stream_stop') {
      const pc = senders.get(body.streamId);
      if (pc) pc.close();
      senders.delete(body.streamId);
    } else if (op === 'close') {
      window.__harnessClosed = (window.__harnessClosed || 0) + 1;
    }
    window.__harnessLog = (window.__harnessLog || []).concat([op + (body.kind ? `:${body.kind}` : body.action ? `:${body.action}` : '')]);
  }

  window.fetch = (url, init) => {
    if (typeof url === 'string' && url.startsWith('https://Wails/')) {
      const name = url.slice('https://Wails/'.length);
      if (name === 'ingame_request') {
        const body = JSON.parse(init.body);
        if (body.token === TOKEN) handle(body);
        return Promise.resolve(new Response(JSON.stringify({ success: body.token === TOKEN })));
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true })));
    }
    return realFetch(url, init);
  };

  function rosterPush() {
    players.forEach((p) => {
      if (p.s === 'DEAD') return;
      const move = p.s === 'IN_VEHICLE' ? int(10, 40) : int(0, 4);
      const rad = p.hd * Math.PI / 180;
      p.x -= Math.sin(rad) * move; p.y += Math.cos(rad) * move;
      if (rnd() < 0.2) p.hd = (p.hd + int(-40, 40) + 360) % 360;
    });
    send({ t: 'roster', seq: Date.now(), part: 1, parts: 1, count: players.length, players });
  }

  window.addEventListener('load', () => {
    document.body.style.background = '#171719 url("../wails-dm-animation/assets/game-background.png") center / cover no-repeat';
    document.body.style.margin = '0';
    document.body.style.height = '100vh';
    const params = new URLSearchParams(location.search);
    const view = params.get('view');
    later(200, () => {
      send({ t: 'state', ok: true, admin: { name: 'snoozs', avatar: 'https://cdn.discordapp.com/embed/avatars/1.png', bans: true, reasons: true }, server: { name: 'My FiveM Server', version: '0.4.81', maxPlayers: 64, self: self.id, panel: true } });
      rosterPush();
      if (view) later(100, () => { const btn = document.querySelector(`#wig [data-nav="${view}"]`); if (btn) btn.click(); });
    });
    setInterval(rosterPush, 2000);
  });
  window.__harness = { send, players, TOKEN };
})();
