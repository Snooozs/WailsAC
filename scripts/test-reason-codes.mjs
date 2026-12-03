// Ban reasons are opaque codes ("Player tried to use noclip (V26)", "Player tried to spawn ped (V256)"): the meaning of a code lives only in
// docs/reason-codes.md. This test keeps the source and that table in step and keeps the convention from
// slipping back to descriptive text. Static only.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const server = read("../Wails/stuff/server/server.lua");
const table = read("../docs/reason-codes.md");

const literal = /Player tried to [a-z0-9 -]+ \(V(\d+)(?: \/ [A-Za-z]+)?\)/g;
const used = new Map();
for (const [name, source] of [["client.lua", client], ["server.lua", server]]) {
  for (const match of source.matchAll(literal)) {
    const code = Number(match[1]);
    used.set(code, (used.get(code) ?? 0) + 1);
    assert.ok(code > 0, `${name}: reason code must be positive`);
  }
}
assert.ok(used.size >= 289, "every detection reason carries a code");
for (const [code, count] of used) {
  assert.equal(count, 1, `V${code} appears ${count} times in the sources; every code names exactly one check`);
}

// An action reads as a verb ("tried to spawn ped"), a tool or cheat kind reads after "use" ("tried to use noclip").
const actionAfterUse = /Player tried to use (spawn|teleport|kill|trigger|stop|hijack|give|remove|attach to|attach vehicles|throw|bomb|request|clear|burn|change|exceed|cause|send|land|repair|explode|override|revive|spam|abuse|fire|detonate|control|tamper|disconnect|blink|spectate)\b/;
for (const [name, source] of [["client.lua", client], ["server.lua", server]]) {
  const match = source.match(actionAfterUse);
  assert.ok(!match, `${name}: a reason for an action uses its verb, not "use": ${match?.[0]}`);
}

const documented = new Set([...table.matchAll(/^\| V(\d+) \|/gm)].map((match) => Number(match[1])));
const retiredLine = table.match(/^Retired: (.+)$/m);
assert.ok(retiredLine, "the table lists retired codes on a 'Retired:' line");
const retired = new Set([...retiredLine[1].matchAll(/V(\d+)/g)].map((match) => Number(match[1])));

for (const code of used.keys()) {
  assert.ok(documented.has(code), `V${code} is used in the sources but missing from docs/reason-codes.md`);
}
for (const code of documented) {
  assert.ok(used.has(code), `V${code} is documented but no source reason uses it; move it to the Retired line`);
  assert.ok(!retired.has(code), `V${code} is both documented and retired`);
}
for (const code of retired) {
  assert.ok(!used.has(code), `retired V${code} came back in the sources; a code is never reused`);
}

const all = [...used.keys(), ...retired];
const rows = [...table.matchAll(/^\| V(\d+) \|/gm)].map((match) => Number(match[1]));
assert.deepEqual(rows, [...rows].sort((a, b) => a - b), "table rows stay in ascending order");
assert.equal(new Set(rows).size, rows.length, "no code has two rows");
assert.ok(Math.max(...all) >= 295, "the highest code is known");

assert.doesNotMatch(client, /'Legacy [A-Za-z]*NoClip/, "NoClip reasons are codes, not descriptions");
assert.doesNotMatch(
  client,
  /Player tried to use noclip \((?!V\d+(?: \/ [A-Za-z]+)?\))/,
  "a noclip reason is `Player tried to use noclip (V<number>)`, nothing else",
);

// server.lua recognises some client reasons by their code; those have to stay in step with the client text and the table.
const parsedFind = [...server.matchAll(/reason:find\('\(V(\d+)\)', 1, true\)/g)].map((match) => Number(match[1]));
assert.deepEqual(parsedFind, [66, 125, 22, 129], "server.lua reads the vehicle warp and height-freeze codes");
const parsedPatterns = new Set([...server.matchAll(/%\(V(\d+)%\)/g)].map((match) => Number(match[1])));
assert.deepEqual(
  [...parsedPatterns].sort((a, b) => a - b),
  [80, 94, 136, 139, 140, 143],
  "server.lua reads exactly these codes through a pattern",
);
for (const code of [22, 129, 80, 94, 136, 139, 140, 143]) {
  assert.ok(documented.has(code), `the code server.lua reads (V${code}) is documented`);
  assert.ok(
    new RegExp(`Player tried to [a-z0-9 -]+ \\(V${code}\\)`).test(client),
    `V${code} is emitted by client.lua`,
  );
}

// The pattern sites read a value behind the code; the client has to print it in the shape the pattern expects.
const clientShapes = [
  [80, /\(V80\): %d', health - state\.lastHealth\)/],
  [94, /\(V94\): ' \.\. candidate\.name/],
  [136, /\(V136\): %d', netId\)/],
  [139, /\(V139\): %s \/ %s'/],
  [140, /\(V140\): %s \/ %s'/],
  [143, /\(V143\): %d \/ %s \/ %s'/],
];
for (const [code, shape] of clientShapes) {
  assert.match(client, shape, `client.lua prints the value behind V${code} the way server.lua parses it`);
}

// None of the old texts the server used to parse may come back.
for (const old of [
  "Unattributed weapon appeared",
  "Repeated health increase by",
  "Vehicle collapsed under the reporter",
  "Vehicle without an owning script appeared",
  "Entity created by the txAdmin monitor resource",
  "Occupied vehicle frozen height-above-ground",
  "(server arbitration:",
  "server-observed engine",
  "server-observed dz",
]) {
  assert.ok(!client.includes(old) && !server.includes(old), `the descriptive text "${old}" is gone from the sources`);
}

console.log(`Ban reason codes: PASS (${used.size} codes in use, ${retired.size} retired)`);
