# `src/` — split source for the fused Lua chunks

`Wails/stuff/client/client.lua` and `Wails/stuff/server/server.lua` must stay a
**single fused Lua chunk each**: the native invoker has to run first, before any
global can be reassigned (AGENTS.md, "Fusion Client/Server"). A fused file of
~19k / ~24k lines is hard to edit, so each chunk is kept here as an ordered set
of byte-exact slices:

```
src/client/NN-*.lua   --concat-->   Wails/stuff/client/client.lua
src/server/NN-*.lua   --concat-->   Wails/stuff/server/server.lua
```

## How it works

- `scripts/assemble-sources.mjs` concatenates the parts in numeric-prefix order
  with **no separator inserted**, so the output is **byte-identical** to the
  original fused file (same SHA-256 → same Luraph input → no behaviour change).
- Because the result is one chunk, lexical scoping is preserved across parts: a
  `local` declared in `00-*` is visible in `06-*`. Your editor will not resolve
  those cross-part references, but the assembled chunk is correct. This is the
  documented trade-off of the fusion.
- Parts may begin inside a large `do`/IIFE block (the file was split at
  statement boundaries, recursing into oversized statements). Such a part is a
  fragment of one construct and is not independently parseable — that is normal
  and byte-safe.

## Workflow

1. Edit the part files under `src/`. **Never edit the fused files directly.**
2. Run `npm run assemble` (or `npm run build:resource`, which assembles first).
3. `npm run test:security` runs `assemble --check` and fails if the parts and
   the fused files have drifted apart.

The fused files are kept committed as generated artifacts so the tests, the
build, fxmanifest and the obfuscation step keep loading the same paths. The
`--check` guard is the single source of truth that they match the parts.

To re-split after large restructuring: `node scripts/split-sources.mjs --write`
(dry run without `--write` prints the boundaries and asserts byte-identity).
