import luaparse from 'luaparse';
import fs from 'fs';
import crypto from 'crypto';

// Choose cut points at top-level statement boundaries, snapping up over the
// contiguous comment/blank run that documents the statement. Byte-identity is
// guaranteed because parts are exact contiguous slices tiling [0,len).

const TARGET_LINES = Number(process.env.TARGET_LINES || 2800);

function analyze(file) {
  const buf = fs.readFileSync(file);
  const txt = buf.toString('utf8');
  if (Buffer.byteLength(txt, 'utf8') !== buf.length) throw new Error('non-utf8 roundtrip mismatch ' + file);
  const ast = luaparse.parse(txt, { luaVersion: '5.3', ranges: true, comments: true, locations: true });
  // byte offset -> is covered by a comment token
  const comments = ast.comments.map(c => c.range).sort((a, b) => a[0] - b[0]);
  // line start offsets
  const lineStart = [0];
  for (let i = 0; i < txt.length; i++) if (txt[i] === '\n') lineStart.push(i + 1);
  const lineOfOffset = off => {
    // binary search: largest lineStart <= off
    let lo = 0, hi = lineStart.length - 1, ans = 0;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (lineStart[m] <= off) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans; // 0-indexed line
  };
  // is the text of line L (0-indexed) entirely blank or comment?
  const lineIsCommentOrBlank = L => {
    const s = lineStart[L];
    const e = (L + 1 < lineStart.length ? lineStart[L + 1] : txt.length);
    const line = txt.slice(s, e);
    if (/^\s*$/.test(line)) return true;
    // every non-whitespace char must lie inside a comment range
    for (let i = s; i < e; i++) {
      const ch = txt[i];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') continue;
      const inComment = comments.some(r => i >= r[0] && i < r[1]);
      if (!inComment) return false;
    }
    return true;
  };
  // snap a statement start offset up to include its leading doc-comment block
  const snap = (stmtStartOff, prevStmtEndOff) => {
    let L = lineOfOffset(stmtStartOff);
    // move up while previous line (L-1) is comment/blank AND its start is after prevStmtEndOff
    while (L > 0) {
      const prevL = L - 1;
      if (lineStart[prevL] < prevStmtEndOff) break; // don't swallow previous statement's bytes
      if (!lineIsCommentOrBlank(prevL)) break;
      L = prevL;
    }
    return lineStart[L];
  };
  return { buf, txt, ast, lineOfOffset, snap };
}

// Inner statement list of a container node (one level), or null if not a container.
function childStatements(node) {
  if (!node) return null;
  switch (node.type) {
    case 'DoStatement':
    case 'WhileStatement':
    case 'RepeatStatement':
    case 'ForNumericStatement':
    case 'ForGenericStatement':
    case 'FunctionDeclaration':
      return node.body || null;
    case 'IfStatement': {
      const out = [];
      for (const c of node.clauses || []) for (const s of c.body || []) out.push(s);
      return out.length ? out : null;
    }
    case 'CallStatement': {
      // ;(function() ... end)()  -> dive into the IIFE body
      let e = node.expression;
      while (e && e.type === 'CallExpression') e = e.base;
      if (e && e.type === 'FunctionDeclaration') return e.body || null;
      return null;
    }
    case 'LocalStatement':
    case 'AssignmentStatement': {
      // local x = function() ... end  /  Trusted.x = function() ... end
      const inits = node.init || node.values || [];
      const fn = inits.find(v => v && v.type === 'FunctionDeclaration');
      return fn ? (fn.body || null) : null;
    }
    default:
      return null;
  }
}

// Depth-ordered list of candidate cut offsets: start offset of every top-level
// statement, and recursively the inner statements of any statement whose byte
// span exceeds TARGET_BYTES, so an oversized IIFE/do-block can be split inside.
const TARGET_BYTES = TARGET_LINES * 48; // ~48 bytes/line heuristic
function collectCandidates(stmts, out, depth) {
  for (const s of stmts) {
    out.push(s.range[0]);
    const span = s.range[1] - s.range[0];
    if (span > TARGET_BYTES && depth < 4) {
      const kids = childStatements(s);
      if (kids && kids.length > 1) collectCandidates(kids, out, depth + 1);
    }
  }
}

function pickCuts(file) {
  const { buf, txt, ast, lineOfOffset, snap } = analyze(file);
  const body = ast.body;
  const candidatesRaw = [];
  collectCandidates(body, candidatesRaw, 0);
  const candidates = [...new Set(candidatesRaw)].sort((a, b) => a - b).filter(o => o > 0);
  const cuts = [0]; // byte offsets where a new part begins; part i = [cuts[i], cuts[i+1])
  let lastCutLine = 0;
  for (const off0 of candidates) {
    const startLine = lineOfOffset(off0); // 0-indexed
    if (startLine - lastCutLine >= TARGET_LINES) {
      // snap up over leading comments, but not past the previous cut
      const off = snap(off0, cuts[cuts.length - 1]);
      if (off > cuts[cuts.length - 1]) {
        cuts.push(off);
        lastCutLine = lineOfOffset(off);
      }
    }
  }
  cuts.push(buf.length);
  // build parts
  const parts = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const slice = buf.subarray(cuts[i], cuts[i + 1]);
    const firstLine = txt.slice(cuts[i]).split('\n').find(l => l.trim().length) || '';
    parts.push({ index: i, startByte: cuts[i], endByte: cuts[i + 1], bytes: slice, startLine: lineOfOffset(cuts[i]) + 1, firstLine: firstLine.replace(/\s+/g, ' ').slice(0, 70) });
  }
  // verify byte identity
  const joined = Buffer.concat(parts.map(p => p.bytes));
  const a = crypto.createHash('sha256').update(buf).digest('hex');
  const b = crypto.createHash('sha256').update(joined).digest('hex');
  if (!buf.equals(joined)) throw new Error('BYTE MISMATCH for ' + file);
  return { parts, sha: a, shaJoined: b, total: buf.length };
}

// one-time / occasional dev tool. Default is a dry run that prints the chosen
// boundaries and asserts byte-identity. `--write` (re)generates the src/ parts.
// Runtime assembly is done by scripts/assemble-sources.mjs, not this file.
const WRITE = process.argv.includes('--write');

const GENERIC = new Set(['function', 'do', 'if', 'for', 'while', 'return', 'local', 'end', 'then', 'createthread', 'addeventhandler', 'citizen']);
function cleanId(id) {
  return id.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28).toLowerCase();
}
function slug(leadingText) {
  const lines = leadingText.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('--'));
  // prefer a declared/assigned name from the first few statements
  for (const l of lines.slice(0, 10)) {
    let m = /^local\s+function\s+([A-Za-z_][\w.]*)/.exec(l)
      || /^function\s+([A-Za-z_][\w.]*)/.exec(l)
      || /^([A-Za-z_][\w.]*)\s*=/.exec(l)
      || /^local\s+([A-Za-z_][\w.]*)\s*=/.exec(l);
    if (m) {
      const id = cleanId(m[1].split('.').filter(Boolean).slice(-2).join('-'));
      if (id && !GENERIC.has(id)) return id;
    }
  }
  // fall back to the first non-generic identifier anywhere in the lead
  const toks = (leadingText.match(/[A-Za-z_][\w.]*/g) || []);
  for (const t of toks) { const id = cleanId(t.split('.').slice(-1)[0]); if (id && !GENERIC.has(id) && id.length > 2) return id; }
  return 'part';
}

const map = [
  ['Wails/stuff/client/client.lua', 'src/client'],
  ['Wails/stuff/server/server.lua', 'src/server'],
];

for (const [f, outDir] of map) {
  const r = pickCuts(f);
  console.log(`\n=== ${f} === ${r.parts.length} parts, sha256=${r.sha.slice(0,16)} joined=${r.shaJoined.slice(0,16)} IDENTICAL=${r.sha === r.shaJoined}`);
  if (r.sha !== r.shaJoined) throw new Error('refusing to continue: byte mismatch');
  const names = r.parts.map((p, i) => `${String(i).padStart(2,'0')}-${i === 0 ? (outDir.endsWith('client') ? 'prelude-invoker' : 'prelude') : slug(p.bytes.toString('utf8').slice(0, 800))}.lua`);
  for (let i = 0; i < r.parts.length; i++) {
    console.log(`  ${names[i].padEnd(34)} L${String(r.parts[i].startLine).padStart(6)}  ${r.parts[i].bytes.length} bytes`);
  }
  if (WRITE) {
    const dir = outDir;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < r.parts.length; i++) fs.writeFileSync(`${dir}/${names[i]}`, r.parts[i].bytes);
    // self-check: concat written files == original
    const back = Buffer.concat(names.map(n => fs.readFileSync(`${dir}/${n}`)));
    if (!back.equals(r.parts.reduce((acc, p) => Buffer.concat([acc, p.bytes]), Buffer.alloc(0)))) throw new Error('written parts do not round-trip');
    const orig = fs.readFileSync(f);
    if (!back.equals(orig)) throw new Error('written parts != original file ' + f);
    console.log(`  WROTE ${r.parts.length} parts to ${dir}/ (round-trip byte-identical)`);
  }
}

