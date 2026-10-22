// Locates a Playwright installation without adding a dependency to this workspace.
// Order: $PLAYWRIGHT_MODULE, a node_modules next to the workspace, the global npm root.
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function loadPlaywright() {
  const candidates = []
  if (process.env.PLAYWRIGHT_MODULE) candidates.push(process.env.PLAYWRIGHT_MODULE)
  try {
    candidates.push(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'))
  } catch {
    // npm not on PATH: fall through to plain resolution
  }
  const require = createRequire(import.meta.url)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return require(candidate)
  }
  try {
    return require('playwright')
  } catch {
    return null
  }
}

export async function launchChromium() {
  const playwright = loadPlaywright()
  if (!playwright) return { skip: 'playwright module not found (set PLAYWRIGHT_MODULE)' }
  try {
    return { browser: await playwright.chromium.launch() }
  } catch (error) {
    return { skip: `chromium could not start: ${String(error.message).split('\n')[0]}` }
  }
}
