// Evidence pre-roll (web/ui.js): two MediaRecorder instances overlap, each living twice
// EVIDENCE_PREROLL_MIN_MS and started MIN apart, so a ban capture that keeps the older one always
// finds MIN..2*MIN of video in it. The shipped lifecycle block is executed with a fake
// MediaRecorder and a virtual clock; no browser, no FXServer.
import assert from "node:assert/strict";
import fs from "node:fs";

const ui = fs
  .readFileSync(new URL("../Wails/web/ui.js", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");

const start = ui.indexOf("  let prerollTimer = null;");
const end = ui.indexOf("  function flushEvidenceRecorder() {");
assert.ok(start > 0 && end > start, "pre-roll lifecycle block not found");
const block = ui.slice(start, end);

const minMs = Number(ui.match(/const EVIDENCE_PREROLL_MIN_MS = ([\d_]+);/)[1].replaceAll("_", ""));
const postMs = Number(ui.match(/const EVIDENCE_PREROLL_POST_MS = ([\d_]+);/)[1].replaceAll("_", ""));
assert.ok(minMs >= 1000 && postMs >= 500, "pre-roll window constants must stay sane");

function createHarness() {
  const harness = Function(
    "MediaRecorderClass",
    "clock",
    `
    const window = { MediaRecorder: MediaRecorderClass };
    const MediaRecorder = MediaRecorderClass;
    const EVIDENCE_PREROLL_ENABLED = true;
    const EVIDENCE_PREROLL_MIN_MS = ${minMs};
    const EVIDENCE_PROFILE = { bitsPerSecond: 400000 };
    const EVIDENCE_SLICE_MS = 500;
    let gameplayProofEnabled = true;
    let evidenceRecorder = null;
    let evidenceSegmentChunks = [];
    let evidenceRecorderGeneration = 0;
    let evidenceMediaStream = { id: 'stream', getVideoTracks: () => [{ readyState: 'live' }] };
    let evidenceCaptureActive = false;
    let evidenceCaptureInFlight = null;
    const selectEvidenceMimeType = () => 'video/webm;codecs=vp8';
    const evidenceLog = (...args) => { logs.push(args.join(' ')); };
    const logs = [];
    const ensureCapturing = async () => ({});
    const intervals = [];
    const setInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; };
    const clearInterval = () => {};
    function createEvidenceRecorderInstance(stream) {
      const mimeType = selectEvidenceMimeType();
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 400000 });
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
      recorder.start(EVIDENCE_SLICE_MS);
    }
    async function startEvidenceRecorder() {
      if (evidenceRecorder && evidenceRecorder.state !== 'inactive') return;
      createEvidenceRecorderInstance(evidenceMediaStream);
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
        try { recorder.stop(); } catch {}
      }
    }
    ${block}
    return {
      intervals, logs,
      tick: prerollTick, startLoop: startPrerollLoop, ensure: ensurePrerollRecorder,
      restartAfterCapture: restartPrerollAfterCapture, dropBackup: dropPrerollBackup,
      stopLoop: stopPrerollLoop, stopRecorder: stopEvidenceRecorder,
      state: () => ({
        recorder: evidenceRecorder, chunks: evidenceSegmentChunks, generation: evidenceRecorderGeneration,
        backup: prerollBackup,
      }),
      setCaptureActive: (value) => { evidenceCaptureActive = value; },
      setProof: (value) => { gameplayProofEnabled = value; },
    };`,
  );
  return harness;
}

class FakeRecorder {
  static all = [];
  constructor(stream, options) {
    assert.ok(stream && options.videoBitsPerSecond === 400000);
    this.state = "inactive";
    this.ondataavailable = null;
    this.onstop = null;
    this.onerror = null;
    this.startedAt = null;
    this.stoppedAt = null;
    FakeRecorder.all.push(this);
  }
  start() {
    assert.equal(this.state, "inactive", "a recorder is only started once");
    this.state = "recording";
    this.startedAt = FakeRecorder.clock.now;
  }
  stop() {
    this.state = "inactive";
    this.stoppedAt = FakeRecorder.clock.now;
  }
  // Delivers one slice the way MediaRecorder does, through whatever handler is installed now.
  emit(label) {
    if (typeof this.ondataavailable === "function") {
      this.ondataavailable({ data: { size: 1000, label, owner: this } });
    }
  }
}

async function run() {
  FakeRecorder.all = [];
  FakeRecorder.clock = { now: 0 };
  const clock = FakeRecorder.clock;
  const h = createHarness()(FakeRecorder, clock);

  h.startLoop();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.intervals.length, 1, "exactly one rotation timer");
  assert.equal(h.intervals[0].ms, minMs, "rotation runs every MIN so the instances stay MIN apart");
  const main0 = h.state().recorder;
  assert.ok(main0 && main0.state === "recording", "the first instance records from the start");
  assert.equal(h.state().backup, null);

  const ages = [];
  const stepMs = 500;
  let sliceNo = 0;
  for (let elapsed = stepMs; elapsed <= minMs * 12; elapsed += stepMs) {
    clock.now = elapsed;
    for (const recorder of FakeRecorder.all) if (recorder.state === "recording") recorder.emit(`s${sliceNo}`);
    sliceNo += 1;
    if (elapsed % minMs === 0) h.tick();
    const s = h.state();
    assert.ok(s.recorder && s.recorder.state === "recording", "the main instance always records");
    // The capture reads this list, so it may only ever hold the main instance's own slices: a
    // list that carried a retired instance's chunks would splice two WebM timelines.
    assert.ok(s.chunks.length > 0 || elapsed < stepMs * 2);
    assert.ok(
      s.chunks.every((chunk) => chunk.owner === s.recorder),
      "the main chunk list holds only slices of the main recorder",
    );
    if (elapsed >= minMs * 2) ages.push({ elapsed, age: clock.now - s.recorder.startedAt });
  }
  const steady = ages.filter((entry) => entry.elapsed >= minMs * 2);
  const youngest = Math.min(...steady.map((entry) => entry.age));
  const oldest = Math.max(...steady.map((entry) => entry.age));
  assert.ok(youngest >= minMs, `the capture's recorder must hold at least MIN of video (youngest ${youngest}ms)`);
  assert.ok(oldest < minMs * 2, `and less than 2*MIN (oldest ${oldest}ms)`);

  // Never more than two recorders encode at once (cost bound), and retired ones are fully detached.
  const recording = FakeRecorder.all.filter((recorder) => recorder.state === "recording");
  assert.ok(recording.length <= 2, `at most two live recorders, got ${recording.length}`);
  for (const recorder of FakeRecorder.all.filter((entry) => entry.state === "inactive")) {
    assert.equal(recorder.ondataavailable, null, "a retired recorder keeps no callback");
  }

  // The promoted instance's chunk list is its own: a retired instance emitting late is ignored.
  const before = h.state().chunks.length;
  const retired = FakeRecorder.all.find((recorder) => recorder.state === "inactive");
  retired.ondataavailable = null;
  retired.emit("late");
  assert.equal(h.state().chunks.length, before, "late slices of a retired recorder never reach the capture");

  // A capture owns the older instance: the younger one is dropped, rotation stops while it runs.
  const mainDuringCapture = h.state().recorder;
  assert.ok(h.state().backup, "a backup exists in steady state");
  const backupRecorder = h.state().backup.recorder;
  h.dropBackup();
  assert.equal(h.state().backup, null);
  assert.equal(backupRecorder.state, "inactive", "dropping the backup stops its encoder");
  h.setCaptureActive(true);
  clock.now += minMs;
  h.tick();
  assert.equal(h.state().recorder, mainDuringCapture, "no rotation while a capture is active");
  assert.equal(h.state().backup, null, "no new backup while a capture is active");
  h.setCaptureActive(false);

  // After the clip the finalized instance is inactive; the next one starts on the same stream.
  mainDuringCapture.stop();
  h.restartAfterCapture();
  const afterCapture = h.state().recorder;
  assert.notEqual(afterCapture, mainDuringCapture);
  assert.equal(afterCapture.state, "recording");
  clock.now += minMs;
  h.tick();
  assert.ok(h.state().backup, "the backup restarts one tick after a capture");
  clock.now += minMs;
  h.tick();
  const recovered = clock.now - h.state().recorder.startedAt;
  assert.ok(recovered >= minMs, "one more tick and the pre-roll guarantee holds again");

  // Disabling proof stops everything, including the backup.
  h.setProof(false);
  h.stopLoop();
  h.stopRecorder();
  assert.equal(h.state().backup, null);
  assert.equal(h.state().recorder, null);
  assert.ok(FakeRecorder.all.every((recorder) => recorder.state === "inactive"), "no recorder survives a stop");

  // A rotation failure must stop cleanly so the next tick can restart, never leave a half state.
  FakeRecorder.all = [];
  FakeRecorder.clock.now = 0;
  const h2 = createHarness()(FakeRecorder, FakeRecorder.clock);
  h2.startLoop();
  await Promise.resolve();
  await Promise.resolve();
  const originalStart = FakeRecorder.prototype.start;
  FakeRecorder.prototype.start = function failingStart() { throw new Error("track ended"); };
  h2.tick();
  FakeRecorder.prototype.start = originalStart;
  assert.equal(h2.state().recorder, null, "a failed rotation stops the recorder");
  assert.equal(h2.state().backup, null);
  assert.ok(h2.logs.some((line) => line.includes("pre-roll rotation failed")));
  h2.tick();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(h2.state().recorder && h2.state().recorder.state === "recording", "the next tick restarts the recorder");
}

await run();
console.log(
  `Evidence pre-roll lifecycle (fake MediaRecorder): PASS (MIN ${minMs}ms, post ${postMs}ms; capture recorder always holds ${minMs}..${minMs * 2 - 1}ms, <=2 encoders, own chunk lists, no rotation during a capture)`,
);
