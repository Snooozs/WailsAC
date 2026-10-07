// The evidence screenshot is the frame at which the player was put into the solo session. The
// pre-roll clip contains that moment; the page tells the Panel where, as a parameter of the mimeType
// (the only free-form string that passes every hop: it is just length-checked to 64 characters).
// Runs the shipped evidenceUploadMimeType and pins the plumbing around it. Nothing here is a live
// FXServer or browser result.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const ui = read("../Wails/web/ui.js");
const server = read("../Wails/stuff/server/server.lua");
const ingress = read("../Wails/stuff/server/ingress.js");

const start = ui.indexOf("function evidenceUploadMimeType(");
assert.ok(start > 0, "evidenceUploadMimeType not found");
const end = ui.indexOf("\n  }\n", start) + 5;
const source = ui.slice(start, end);

const constant = (name) => Number(ui.match(new RegExp(`const ${name} = ([\\d_]+);`))[1].replace(/_/g, ""));
const run = (mimeType, preroll, ...args) => new Function(
  "evidenceMimeType", "EVIDENCE_PREROLL_ENABLED", "EVIDENCE_ISOLATION_LEAD_MS", "EVIDENCE_ISOLATION_MAX_MS",
  `${source}\nreturn evidenceUploadMimeType(...arguments[4]);`,
)(mimeType, preroll, constant("EVIDENCE_ISOLATION_LEAD_MS"), constant("EVIDENCE_ISOLATION_MAX_MS"), args);

const lead = constant("EVIDENCE_ISOLATION_LEAD_MS");
assert.ok(lead >= 200 && lead <= 1000, "the lead must cover the request trip without reaching into old footage");

// The retained recorder started at t=1000, the request arrived at t=5000: the clip is 4000ms old at
// that point, the isolation happened `lead` before it.
for (const mime of ["video/webm", "video/webm;codecs=vp8"]) {
  const withIsolation = run(mime, true, 5000, 1000, true);
  assert.equal(withIsolation, `${mime};wails-iso=${4000 - lead}`);
  assert.ok(withIsolation.length <= 64, "stays within the 64 characters every hop accepts");
  assert.match(withIsolation, /;wails-iso=\d{1,6}$/, "the Panel parses exactly this shape");
  // No usable offset: the clip keeps its plain mimeType and the Panel takes the first frame.
  assert.equal(run(mime, true, 5000, 1000, false), mime, "a reset recorder starts after the isolation");
  assert.equal(run(mime, false, 5000, 1000, true), mime, "no pre-roll, no offset");
  assert.equal(run(mime, true, 1200, 1000, true), mime, "an offset inside the lead is no offset");
  assert.equal(run(mime, true, 1000 + 40_000, 1000, true), mime, "an absurd offset is dropped");
  assert.equal(run(mime, true, NaN, 1000, true), mime);
  assert.equal(run(mime, true, 5000, undefined, true), mime);
}

// The same string goes into begin and finalize, and the clock starts before the first await.
const upload = ui.slice(ui.indexOf("async function uploadEvidence(captureId)"));
const body = upload.slice(0, upload.indexOf("\n  }\n"));
const clockAt = body.indexOf("const requestArrivedAt = performance.now();");
const firstAwait = body.indexOf("await ");
assert.ok(clockAt > 0 && clockAt < firstAwait, "the clock starts before the first await");
assert.match(body, /const retainedStartedAt = evidenceRecorderStartedAt;/);
assert.match(body, /usedRetainedSegment = EVIDENCE_PREROLL_ENABLED && attempt === 1;/, "only the unreset first attempt keeps the pre-roll");
assert.match(body, /phase: 'begin', mimeType: uploadMimeType/);
assert.match(body, /phase: 'finalize',[\s\S]*?mimeType: uploadMimeType,/);
assert.doesNotMatch(body, /mimeType: evidenceMimeType/, "no post may go out under the plain mimeType");
// Every recorder instance records its start, including the promoted pre-roll backup.
assert.match(ui, /recorder\.start\(EVIDENCE_SLICE_MS\);\s*evidenceRecorderStartedAt = performance\.now\(\);/);
assert.match(ui, /recorder\.start\(EVIDENCE_SLICE_MS\);\s*backup\.startedAt = performance\.now\(\);/);
assert.match(ui, /evidenceRecorderStartedAt = next\.startedAt;/);

// No hop may tighten the mimeType check, or the parameter turns every pre-roll upload into a rejection.
assert.match(server, /#data\.mimeType > 64/);
assert.match(ingress, /payload\.mimeType\.length <= 64/);
assert.doesNotMatch(server + ingress, /mimeType:match|mimeType == ['"]|mimeType\.(?:startsWith|match|test|split|includes)/, "nothing interprets the mimeType");

console.log("Screenshot at the solo-session moment: PASS");
