// Reads a FiveM profiler capture (the Chrome trace behind localhost:29200/profileData.json) and prints where Wails
// spends its time, its regular spikes and every long frame, together with the DevMode diag:* markers written by
// client.lua (gap, profiler-block, slow-native, heap, heap-drop, gc-cycle, calibration).
//
//   node --max-old-space-size=6144 scripts/analyze-profile.mjs [file.json | url] [--out report.txt]
//
// Without an argument it downloads http://localhost:29200/profileData.json (only while FiveM still holds the
// capture) into profileData.json next to the report. Pairing is by name with a stack: FiveM drops the odd E event,
// and a second B of a non-recursive tick closes the orphan.
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outFile = outIndex >= 0 ? args[outIndex + 1] : "profile-report.txt";
const source = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--out") || "http://localhost:29200/profileData.json";

let bytes;
if (/^https?:/.test(source)) {
  const response = await fetch(source);
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  bytes = Buffer.from(await response.arrayBuffer());
  writeFileSync("profileData.json", bytes);
} else {
  bytes = readFileSync(source);
}

// A two-minute capture is larger than the longest string V8 allows (the screenshots), so the events are cut out of
// the byte buffer one by one and screenshot objects are dropped before anything is parsed.
function readEvents(buffer) {
  const start = buffer.indexOf("\"traceEvents\"");
  if (start < 0) throw new Error("no traceEvents array");
  let index = buffer.indexOf(0x5b, start) + 1;
  const events = [];
  const screenshot = Buffer.from("\"ph\":\"O\"");
  while (index < buffer.length) {
    while (index < buffer.length && buffer[index] !== 0x7b && buffer[index] !== 0x5d) index++;
    if (index >= buffer.length || buffer[index] === 0x5d) break;
    const objectStart = index;
    let depth = 0;
    let inString = false;
    for (; index < buffer.length; index++) {
      const byte = buffer[index];
      if (inString) {
        if (byte === 0x5c) index++;
        else if (byte === 0x22) inString = false;
      } else if (byte === 0x22) inString = true;
      else if (byte === 0x7b) depth++;
      else if (byte === 0x7d && --depth === 0) { index++; break; }
    }
    const slice = buffer.subarray(objectStart, index);
    const head = slice.subarray(0, Math.min(slice.length, 400));
    if (head.indexOf(screenshot) >= 0 && slice.length > 4000) continue;
    events.push(JSON.parse(slice.toString("utf8")));
  }
  return events;
}
const all = readEvents(bytes);
bytes = null;
const raw = all.filter((e) => e.ph === "B" || e.ph === "E").sort((a, b) => a.ts - b.ts);
const t0 = raw[0].ts;
const seconds = (raw[raw.length - 1].ts - t0) / 1e6;
const rel = (ts) => (ts - t0) / 1e6;
const ms = (us) => us / 1000;
const out = [];
const log = (line = "") => out.push(line);

const nonRecursive = (name) => name === "Resource Manager Tick" || name.startsWith("tick (");
const spans = [];
const opens = [];
function finish(open, ts) {
  const dur = Math.max(0, ts - open.ts);
  const span = { name: open.name, start: open.ts, end: ts, dur, self: Math.max(0, dur - open.childSum), path: open.path, kids: open.kids };
  spans.push(span);
  if (opens.length) {
    const parent = opens[opens.length - 1];
    if (!open.name.startsWith("diag:")) parent.childSum += dur;
    parent.kids.push(span);
  }
}
for (const event of raw) {
  if (event.ph === "B") {
    if (nonRecursive(event.name)) {
      const index = opens.findLastIndex((o) => o.name === event.name);
      if (index !== -1) while (opens.length > index) finish(opens.pop(), event.ts);
    }
    opens.push({ name: event.name, ts: event.ts, childSum: 0, kids: [], path: opens.map((o) => o.name) });
  } else {
    const index = opens.findLastIndex((o) => o.name === event.name);
    if (index === -1) {
      const last = opens[opens.length - 1];
      if (last && last.name.startsWith("diag:")) finish(opens.pop(), event.ts);
      continue;
    }
    while (opens.length > index + 1) finish(opens.pop(), event.ts);
    finish(opens.pop(), event.ts);
  }
}
while (opens.length) finish(opens.pop(), raw[raw.length - 1].ts);

const quantile = (list, q) => (list.length ? list[Math.min(list.length - 1, Math.floor(q * list.length))] : 0);
const isThread = (name) => name.startsWith("thread @Wails/");
const isDiag = (name) => name.startsWith("diag:");
const wailsTicks = spans.filter((s) => s.name === "tick (Wails)").sort((a, b) => a.start - b.start);
const frames = spans.filter((s) => s.name === "Resource Manager Tick").sort((a, b) => a.start - b.start);
const beginFrames = all.filter((e) => e.ph === "I" && e.name === "BeginFrame").map((e) => e.ts).sort((a, b) => a - b);

// Long frames: gaps between BeginFrame events (or frame ticks) over 12 ms; a frame whose Wails tick holds most of it
// is a Wails stall frame and is kept out of the averages.
const frameStarts = beginFrames.length > 100 ? beginFrames : frames.map((f) => f.start);
const longFrames = [];
for (let i = 1; i < frameStarts.length; i++) {
  const gap = frameStarts[i] - frameStarts[i - 1];
  if (gap > 12000) longFrames.push({ start: frameStarts[i - 1], end: frameStarts[i], dur: gap });
}
const wailsInFrame = (frame) => wailsTicks.filter((t) => t.start >= frame.start && t.start < frame.end).reduce((a, t) => a + t.dur, 0);
const stallFrames = longFrames.filter((f) => wailsInFrame(f) > f.dur * 0.5);
const inStall = (s) => stallFrames.some((f) => s.start >= f.start && s.start < f.end);
const stallTime = stallFrames.reduce((a, f) => a + (f.end - f.start), 0) / 1e6;
const effective = seconds - stallTime;

const stats = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const total = sorted.reduce((a, b) => a + b, 0);
  return { n: sorted.length, total, med: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), max: sorted[sorted.length - 1] || 0 };
};
const row = (label, st, per) => `${label.slice(0, 44).padEnd(45)} n=${String(st.n).padStart(6)} ${(ms(st.total) / per).toFixed(3).padStart(8)} ms/s  med ${ms(st.med).toFixed(3).padStart(7)}  p95 ${ms(st.p95).toFixed(3).padStart(7)}  max ${ms(st.max).toFixed(3).padStart(8)}`;

log(`capture ${seconds.toFixed(1)} s, ${frames.length} frames (${(frames.length / seconds).toFixed(0)} FPS), frame gaps over 12 ms: ${longFrames.length}, of them Wails stall frames: ${stallFrames.length} (${(stallTime * 1000).toFixed(0)} ms)`);
log();
log("== resource ticks (whole capture) ==");
for (const name of [...new Set(spans.filter((s) => s.name.startsWith("tick (")).map((s) => s.name))].sort()) {
  log(row(name, stats(spans.filter((s) => s.name === name).map((s) => s.dur)), seconds));
}
const wailsAll = stats(wailsTicks.map((t) => t.dur));
const wailsOut = stats(wailsTicks.filter((t) => !inStall(t)).map((t) => t.dur));
log(`Wails: ${(ms(wailsAll.total) / seconds).toFixed(2)} ms/s with stall frames, ${(ms(wailsOut.total) / effective).toFixed(2)} ms/s without`);

// Per worker, top-level scopes only (outside stall frames).
const worker = (name) => {
  if (name.startsWith("legacy:")) return "legacyMain (sections)";
  if (name.startsWith("integrity:")) return "globalIntegrityWatchdog";
  if (name.startsWith("nativeExec:")) return "nativeExecWatchdog";
  if (name.startsWith("noclip:")) return "noClipLegacy (sections)";
  if (name.startsWith("liveness:")) return "resourceLiveness (sections)";
  if (name.startsWith("v1v15:")) return "noClipV1V15 (sections)";
  if (name.startsWith("heartbeat")) return "heartbeat";
  if (name.startsWith("event")) return "events/exports";
  return name.replace(/^(wails-body:|wails-fence:|wails-resume:|wails-commit:|sample:)/, "");
};
const topLevel = spans.filter((s) => !inStall(s) && s.path.includes("tick (Wails)") && !isThread(s.name) && !isDiag(s.name)
  && s.name !== "tick (Wails)" && s.path.filter((p) => p !== "Resource Manager Tick" && p !== "tick (Wails)" && !isThread(p)).length === 0);
const groups = new Map();
for (const span of topLevel) {
  const key = worker(span.name);
  const entry = groups.get(key) || { total: 0, kinds: new Map() };
  entry.total += span.dur;
  entry.kinds.set(span.name, (entry.kinds.get(span.name) || 0) + span.dur);
  groups.set(key, entry);
}
const unscoped = spans.filter((s) => !inStall(s) && s.path.includes("tick (Wails)") && isThread(s.name)).reduce((a, s) => a + s.self, 0);
log();
log("== Wails per worker, top-level scopes, without stall frames (ms/s) ==");
for (const [key, entry] of [...groups.entries()].sort((a, b) => b[1].total - a[1].total)) {
  const kinds = [...entry.kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, d]) => `${n.replace(/^wails-/, "")}=${(ms(d) / effective).toFixed(2)}`).join(" ");
  log(`${key.padEnd(32)} ${(ms(entry.total) / effective).toFixed(3).padStart(7)}   ${kinds}`);
}
log(`${"(unscoped Wails thread time)".padEnd(32)} ${(ms(unscoped) / effective).toFixed(3).padStart(7)}`);

log();
log("== sections and sub-scopes (without stall frames) ==");
const sectioned = spans.filter((s) => !inStall(s) && /^(legacy:|noclip:|liveness:|v1v15:|wails-commit:|nativeExec:|integrity:|heartbeat:|sample:)/.test(s.name));
const sectionNames = [...new Set(sectioned.map((s) => s.name))];
const sectionRows = sectionNames.map((name) => [name, stats(sectioned.filter((s) => s.name === name).map((s) => s.dur))]).sort((a, b) => b[1].total - a[1].total);
for (const [name, st] of sectionRows.slice(0, 60)) log(row(name, st, effective));

log();
log("== regular Wails spikes: ticks over 1.4 ms outside stall frames, by the workers inside ==");
const regular = wailsTicks.filter((t) => !inStall(t) && t.dur > 1400);
const combos = new Map();
for (const tick of regular) {
  const parts = topLevel.filter((s) => s.start >= tick.start && s.end <= tick.end).map((s) => worker(s.name));
  const key = [...new Set(parts)].sort().join(" + ") || "(unscoped)";
  const entry = combos.get(key) || { n: 0, total: 0, max: 0 };
  entry.n++; entry.total += tick.dur; entry.max = Math.max(entry.max, tick.dur);
  combos.set(key, entry);
}
log(`${regular.length} of ${wailsTicks.length} Wails ticks, over 3 ms: ${wailsTicks.filter((t) => !inStall(t) && t.dur > 3000).length}`);
for (const [key, entry] of [...combos.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14)) {
  log(`  ${key.slice(0, 70).padEnd(71)} n=${String(entry.n).padStart(4)} avg ${ms(entry.total / entry.n).toFixed(2)} max ${ms(entry.max).toFixed(2)} ms`);
}
log("largest regular ticks:");
for (const tick of [...regular].sort((a, b) => b.dur - a.dur).slice(0, 8)) {
  const parts = spans.filter((s) => s.start >= tick.start && s.end <= tick.end && !isDiag(s.name) && !isThread(s.name) && s !== tick && s.dur > 300)
    .sort((a, b) => b.dur - a.dur).slice(0, 5).map((s) => `${s.name.slice(0, 34)}=${ms(s.dur).toFixed(2)}`);
  log(`  ${rel(tick.start).toFixed(2)}s ${ms(tick.dur).toFixed(2)} ms  ${parts.join(" | ")}`);
}

// DevMode probes.
const markers = spans.filter((s) => isDiag(s.name)).map((s) => ({ at: s.start, name: s.name, kind: s.name.split(" ")[0] }));
log();
log("== diag markers ==");
if (!markers.length) {
  log("none: the capture ran without DevMode, or with a client build older than the probes");
} else {
  const kinds = new Map();
  for (const m of markers) kinds.set(m.kind, (kinds.get(m.kind) || 0) + 1);
  log([...kinds.entries()].map(([k, n]) => `${k}=${n}`).join("  "));
  for (const m of markers.filter((m) => m.kind === "diag:clock" || m.kind === "diag:calibration")) log(`  ${rel(m.at).toFixed(2)}s ${m.name}`);
  const heaps = markers.filter((m) => m.kind === "diag:heap").map((m) => ({ at: m.at, kb: Number(m.name.split(" ")[1].replace("KB", "")) }));
  if (heaps.length) {
    const kb = heaps.map((h) => h.kb);
    log(`  heap ${Math.min(...kb).toFixed(0)}-${Math.max(...kb).toFixed(0)} KB over ${heaps.length} readings`);
  }
  const gcs = markers.filter((m) => m.kind === "diag:gc-cycle");
  if (gcs.length > 1) {
    const intervals = gcs.slice(1).map((g, i) => (g.at - gcs[i].at) / 1e6);
    log(`  gc cycles: ${gcs.length}, interval ${Math.min(...intervals).toFixed(1)}-${Math.max(...intervals).toFixed(1)} s`);
  }
  // diag:alloc <scope> <x>KB/s per ten second report (the top allocators of that window) and diag:alloc-total.
  const totals = markers.filter((m) => m.kind === "diag:alloc-total").map((m) => Number(m.name.split(" ")[1].replace("KB/s", "")));
  if (totals.length) {
    const average = totals.reduce((sum, value) => sum + value, 0) / totals.length;
    log(`  allocation: ${average.toFixed(1)} KB/s on average over ${totals.length} reports (${Math.min(...totals).toFixed(0)}-${Math.max(...totals).toFixed(0)})`);
    const byScope = new Map();
    for (const m of markers.filter((m) => m.kind === "diag:alloc")) {
      const parts = m.name.split(" ");
      const rate = Number(parts[parts.length - 1].replace("KB/s", ""));
      const scope = parts.slice(1, -1).join(" ");
      const entry = byScope.get(scope) || { sum: 0, seen: 0 };
      entry.sum += rate;
      entry.seen += 1;
      byScope.set(scope, entry);
    }
    const rows = [...byScope.entries()].map(([scope, e]) => ({ scope, avg: e.sum / totals.length, seen: e.seen }))
      .sort((a, b) => b.avg - a.avg);
    log("  top allocators (KB/s averaged over all reports; a scope missing from a report counts as 0 there):");
    for (const row of rows.slice(0, 25)) {
      log(`    ${row.avg.toFixed(1).padStart(8)} KB/s  ${(100 * row.avg / average).toFixed(1).padStart(5)}%  in ${row.seen}/${totals.length}  ${row.scope}`);
    }
  }
  for (const kind of ["diag:profiler-block", "diag:slow-native", "diag:gap", "diag:heap-drop"]) {
    const list = markers.filter((m) => m.kind === kind);
    if (!list.length) continue;
    log(`  ${kind}: ${list.length}, first ones:`);
    for (const m of list.slice(0, 8)) log(`    ${rel(m.at).toFixed(3)}s ${m.name}`);
  }
}

// Every long frame, with what Wails did in it and the markers around it.
const scopeEvents = raw.filter((e) => !isDiag(e.name) && !nonRecursive(e.name) && !isThread(e.name));
const neighbour = (ts, before) => {
  let lo = 0, hi = scopeEvents.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (scopeEvents[mid].ts <= ts) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const event = before ? scopeEvents[found] : scopeEvents[found + 1];
  return event ? `${event.ph === "B" ? ">" : "<"}${event.name}` : "-";
};
log();
log("== long frames (over 12 ms) ==");
if (!longFrames.length) log("none");
const listed = [...stallFrames, ...longFrames.filter((f) => !stallFrames.includes(f)).slice(0, 12)];
if (longFrames.length > listed.length) log(`(all ${stallFrames.length} Wails stall frames first, then ${listed.length - stallFrames.length} of the other ${longFrames.length - stallFrames.length} long frames)`);
for (const frame of listed) {
  const wails = wailsInFrame(frame);
  log(`${rel(frame.start).toFixed(3)}s frame ${ms(frame.dur).toFixed(1)} ms, Wails ${ms(wails).toFixed(1)} ms`);
  const inside = spans.filter((s) => s.start >= frame.start && s.start < frame.end && s.path.includes("tick (Wails)") && !isDiag(s.name) && !isThread(s.name) && s.dur > 1000)
    .sort((a, b) => a.start - b.start).slice(0, 12);
  for (const s of inside) log(`    ${rel(s.start).toFixed(4)}s ${s.name.slice(0, 50)} ${ms(s.dur).toFixed(2)} ms (self ${ms(s.self).toFixed(2)})`);
  const near = markers.filter((m) => m.at >= frame.start - 1e6 && m.at <= frame.end + 1e6 && m.kind !== "diag:heap");
  const heapNear = markers.filter((m) => m.kind === "diag:heap" && m.at >= frame.start - 500000 && m.at <= frame.end + 500000);
  for (const m of near) {
    const where = m.at < frame.start ? "before" : m.at > frame.end ? "after" : "inside";
    let extra = "";
    if (m.kind === "diag:gap") {
      const gapMs = Number((m.name.match(/gap ([\d.]+)ms/) || [])[1] || 0);
      extra = `  between ${neighbour(m.at - gapMs * 1000, true)} and ${neighbour(m.at, false)}`;
    }
    log(`    [${where}] ${rel(m.at).toFixed(3)}s ${m.name}${extra}`);
  }
  if (heapNear.length) log(`    heap around it: ${heapNear.map((m) => m.name.split(" ")[1]).join(" ")}`);
  const gapsInside = near.filter((m) => m.kind === "diag:gap" && m.at >= frame.start && m.at <= frame.end);
  const blocksInside = near.filter((m) => m.kind === "diag:profiler-block" && m.at >= frame.start && m.at <= frame.end);
  const nativesInside = near.filter((m) => m.kind === "diag:slow-native" && m.at >= frame.start && m.at <= frame.end);
  const gcNear = near.some((m) => m.kind === "diag:gc-cycle" || m.kind === "diag:heap-drop");
  const hasClock = markers.some((m) => m.kind === "diag:clock" && !m.name.includes("source=none"));
  let verdict;
  if (!markers.length) verdict = "no diag markers in this capture";
  else if (blocksInside.length) verdict = "time went into the profiler natives themselves (capture artefact)";
  else if (nativesInside.length) verdict = `a native blocked: ${nativesInside.map((m) => m.name.split(" ")[1]).join(", ")}`;
  else if (gapsInside.length && gcNear) verdict = "Lua time between scopes with a GC cycle or heap drop next to it (GC pass likely)";
  else if (gapsInside.length) verdict = "Lua time between scopes, no GC sign nearby (engine/OS or unscoped Wails code)";
  else if (!hasClock && gcNear) verdict = "no wall clock in this client; a GC cycle or heap drop lies within 1 s of the frame (GC pass likely)";
  else if (!hasClock) verdict = "no wall clock in this client and no GC sign within 1 s of the frame";
  else verdict = "no probe fired inside the frame: the time is outside Wails Lua (or the frame timer calibration failed)";
  log(`    verdict: ${verdict}`);
}

console.log(out.join("\n"));
writeFileSync(outFile, out.join("\n") + "\n");
console.error(`report written to ${outFile}`);
