import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pocDirectory = dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = resolve(pocDirectory, "..");

export function read(relativePath) {
  return readFileSync(resolve(repositoryRoot, relativePath), "utf8");
}

export function contract(source, expression, message) {
  assert.match(source, expression, message);
}

export function pass(name) {
  process.stdout.write(`PASS ${name}\n`);
}

export { assert };
