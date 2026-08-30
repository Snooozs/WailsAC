// Emits Luraph v14-compatible copies of the three protected Lua chunks without changing the
// repository, which stays on v15 syntax. This exists so a v14-versus-v15 performance comparison
// costs one build instead of a source migration plus a rewrite of every v15 syntax pin - the
// decision to move back has not been made, and should be made on measurements rather than on the
// cost of getting them.
//
// v15 attributes map one-to-one onto the v14 macros they replaced:
//   function(...) LPH_ATTRIBUTES(VM(NONE)) body end   -> LPH_NO_VIRTUALIZE(function(...) body end)
//   function(...) LPH_ATTRIBUTES(PRESET(FAST)) body end -> LPH_JIT_MAX(function(...) body end)
//
//   node scripts/to-v14.mjs [outputDir]      (default: dist/v14)
import fs from "node:fs";
import path from "node:path";

const SOURCES = [
  "Wails/stuff/client/client.lua",
  "Wails/stuff/server/server.lua",
  "Wails/stuff/shared/shared.lua",
];

const ATTRIBUTE_MACROS = [
  { attribute: "LPH_ATTRIBUTES(VM(NONE))", macro: "LPH_NO_VIRTUALIZE" },
  { attribute: "LPH_ATTRIBUTES(PRESET(FAST))", macro: "LPH_JIT_MAX" },
];

// The unobfuscated passthrough shims. v14 needs the macros it actually has; leaving a v15-only
// name here would be a compiler error on v14 exactly as the reverse is on v15.
const V15_SHIM = `    LPH_ATTRIBUTES = function() end
    -- Attribute constructors used in the bodies below. Luraph consumes LPH_ATTRIBUTES at compile
    -- time and never evaluates these; they exist only so the same source runs unobfuscated.
    VM = function() end
    PRESET = function() end`;
const V14_SHIM = `    LPH_JIT = function(...) return ... end
    LPH_JIT_MAX = function(...) return ... end
    LPH_JIT_ULTRA = function(...) return ... end
    LPH_NO_VIRTUALIZE = function(...) return ... end
    LPH_NO_UPVALUES = function(f) return(function(...) return f(...) end) end`;
const V15_SHIM_SERVER = V15_SHIM.replace("    VM = function() end\n", "");
const V14_SHIM_SERVER = V14_SHIM;

/** Finds the `end` that closes a function opened on `openIndex`, by matching the indentation of
 *  the statement that opened it. Every attribute site in these files is a statement-level
 *  declaration, so the closing `end` is always at that same indentation. */
function findClosingEnd(lines, openIndex, indent) {
  for (let i = openIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === `${indent}end` || line === `${indent}end)` || line === `${indent}end)()`) return i;
  }
  return -1;
}

function convert(file) {
  const raw = fs.readFileSync(file, "utf8");
  const crlf = raw.includes("\r\n");
  const lines = raw.split("\n").map((l) => l.replace(/\r$/, ""));
  let converted = 0;

  for (let i = 0; i < lines.length; i++) {
    const spec = ATTRIBUTE_MACROS.find((entry) => lines[i].includes(entry.attribute));
    // Comment lines mention the attribute names; only real call sites are rewritten.
    if (!spec || lines[i].trim().startsWith("--")) continue;

    const openIndex = lines[i].indexOf(spec.attribute);
    const before = lines[i].slice(0, openIndex).replace(/\s+$/, "");
    const after = lines[i].slice(openIndex + spec.attribute.length);
    const functionStart = before.lastIndexOf("function");
    if (functionStart === -1) throw new Error(`${file}:${i + 1}: attribute without a function head`);

    const head = before.slice(functionStart);
    const prefix = before.slice(0, functionStart);

    // Single-line form: the whole function closes on this line.
    if (/\bend\b/.test(after)) {
      const lastEnd = after.lastIndexOf("end");
      const body = after.slice(0, lastEnd).replace(/^\s+/, " ").replace(/\s+$/, "");
      const tail = after.slice(lastEnd + 3);
      lines[i] = `${prefix}${spec.macro}(${head}${body} end)${tail}`;
      converted++;
      continue;
    }

    const indent = lines[i].match(/^\s*/)[0];
    const close = findClosingEnd(lines, i, indent);
    if (close === -1) throw new Error(`${file}:${i + 1}: no matching close for ${spec.macro}`);
    lines[i] = `${prefix}${spec.macro}(${head}`;
    // `end` -> `end)`, `end)` -> `end))`, `end)()` -> `end))()`
    lines[close] = lines[close].replace(/^(\s*end)(\)?(\(\))?)$/, (_m, tail, rest) =>
      `${tail})${rest ?? ""}`);
    converted++;
  }

  let output = lines.join(crlf ? "\r\n" : "\n");
  const shim = file.includes("server.lua") ? V15_SHIM_SERVER : V15_SHIM;
  const replacement = file.includes("server.lua") ? V14_SHIM_SERVER : V14_SHIM;
  if (output.includes(shim.replace(/\n/g, crlf ? "\r\n" : "\n"))) {
    output = output.replace(shim.replace(/\n/g, crlf ? "\r\n" : "\n"),
      replacement.replace(/\n/g, crlf ? "\r\n" : "\n"));
  } else if (converted > 0) {
    throw new Error(`${file}: attribute sites converted but the v15 shim block was not found`);
  }

  return { output, converted };
}

const outputDir = process.argv[2] ?? path.join("dist", "v14");
let total = 0;
for (const file of SOURCES) {
  const { output, converted } = convert(file);
  if (/LPH_ATTRIBUTES\s*\(\s*(VM|PRESET)/.test(output)) {
    throw new Error(`${file}: an attribute call survived the conversion`);
  }
  const target = path.join(outputDir, file.replace(/^Wails\//, ""));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, output);
  console.log(`${file} -> ${target} (${converted} attribute site(s) converted)`);
  total += converted;
}
console.log(`\n${total} site(s) converted; the repository itself is untouched and stays on v15.`);
console.log("\nTo build a v14 artifact:");
console.log("  1. npm run build:resource            (stages dist/Wails as usual)");
console.log(`  2. copy the three files from ${outputDir} over their counterparts in dist/Wails`);
console.log("  3. upload those three to Luraph with Obfuscation Node v14, Target Version FiveM");
console.log("     and Optimization Level 1; leave Intense VM / GC Fixes / VM Compression off");
console.log("  4. put the obfuscated results back into dist/Wails and deploy\n");
