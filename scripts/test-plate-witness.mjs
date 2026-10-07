// AntiVehiclePlateChanger: a plate an integrated resource sets on the occupied vehicle is explained by
// a client-local witness (never sent, never a grant). Static pins: the three installer mirrors, the
// recorder's trust conditions, the head-of-export branch and the lane's use of the witness.
// Nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const sharedLua = read("../Wails/stuff/shared/shared.lua");
const sharedJs = read("../Wails/stuff/shared/shared.js");

const NATIVE = "SetVehicleNumberPlateText";

// Installer: provenance-checked on Lua and client, observed on the JS client.
assert.match(sharedLua, new RegExp(`local provenanceCheckedNatives = \\{[^}]*\\b${NATIVE} = true`), "shared.lua provenance-checks the plate native");
assert.match(client, new RegExp(`Trusted\\.ProvenanceCheckedObservationNatives = \\{[^}]*\\b${NATIVE} = true`), "client provenance-checks the plate native");
assert.match(sharedJs, new RegExp(`const clientObservedNatives = new Set\\(\\[[^\\]]*"${NATIVE}"`), "shared.js observes the plate native on the client");
assert.match(sharedLua, /installHook\('SetVehicleNumberPlateText', 'appearance', vehicleTarget\)/, "hook stays on the occupied vehicle only");

// The recorder only trusts a managed, integrated, running resource and never leaves the client.
const recorderStart = client.indexOf("function Trusted.recordInstalledPlateAction(unmanaged)");
assert.ok(recorderStart > 0, "plate recorder not found");
const recorder = client.slice(recorderStart, client.indexOf("\n    end\n", recorderStart));
assert.match(recorder, /or unmanaged == true\s*then\s*return false/, "an unmanaged call must not stamp a witness");
assert.match(recorder, /marker ~= '6'/, "only integrated resources stamp a witness");
assert.match(recorder, /invokingResource == 'Wails'/, "Wails itself never stamps");
assert.doesNotMatch(recorder, /internalTriggerServerEvent|grantPlayerAction|actionGrants/, "the plate witness stays local");

// The branch sits at the head of the export, ahead of the category and bucket checks.
const exportStart = client.indexOf("'ObserveInstalledAction', function(nativeName, detail, unmanaged)");
assert.match(
  client.slice(exportStart, exportStart + 700),
  /nativeName == 'SetVehicleNumberPlateText' then\s*return Trusted\.recordInstalledPlateAction\(unmanaged\)/,
);

// The lane: reports only when neither the witness nor an uninstrumented resource explains the change.
const laneStart = client.indexOf("if enabled('AntiVehiclePlateChanger') then");
const lane = client.slice(laneStart, client.indexOf("state.lastVehicle = vehicle", laneStart));
assert.match(lane, /trustedSessionState\.installedPlateActionAt/);
assert.match(lane, /% 4294967296 < 5000/, "the witness expires after five seconds, wrap-safe");
assert.match(lane, /Trusted\.UninstrumentedClientCode\(plateNow\) == true/, "an uninstrumented client resource pauses the lane");
assert.match(lane, /if not plateExplained then\s*report\('AntiVehiclePlateChanger'/);
assert.match(lane, /state\.lastVehiclePlate = plate/, "the baseline keeps following the plate");

console.log("AntiVehiclePlateChanger witness: PASS");
