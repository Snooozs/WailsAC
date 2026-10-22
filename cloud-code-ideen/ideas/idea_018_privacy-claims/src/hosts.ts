// Which other servers the code talks to or tells a browser to talk to. Hosts come from `http(s)://` literals in the source
// and from the browser's Content-Security-Policy; each one needs a decision in the ledger.
import type { Evidence, Repo } from './repo.ts'
import { evidenceFor } from './repo.ts'

export const HOST_PATTERN = /https?:\/\/([A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9])/g

/** Addresses that are the machine itself. */
export const isLoopback = (host: string): boolean => host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === 'internal'

export function hostsIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(HOST_PATTERN)) if (!isLoopback(m[1])) out.add(m[1].toLowerCase())
  return [...out].sort()
}

/** Where each host is mentioned: the first line in each file that names it. */
export function scanHosts(repo: Repo, dirs: string[], extensions: string[]): Map<string, Evidence[]> {
  const found = new Map<string, Evidence[]>()
  for (const dir of dirs) {
    for (const file of repo.list(dir, extensions)) {
      const text = repo.read(file)
      if (text === null) continue
      for (const host of hostsIn(text)) {
        const evidence = evidenceFor(file, text, new RegExp(`https?://${host.replace(/\./g, '\\.')}`, 'i'))
        if (evidence) found.set(host, [...(found.get(host) ?? []), evidence])
      }
    }
  }
  return found
}
