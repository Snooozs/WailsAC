// A .env file: KEY=value lines. Commented-out `# KEY=value` lines are reported too, as documentation of an optional setting.
export interface DotenvEntry { name: string; value: string; line: number; commented: boolean }

export function parseDotenv(text: string): DotenvEntry[] {
  const out: DotenvEntry[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    const active = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if (active) { out.push({ name: active[1], value: active[2].trim(), line: i + 1, commented: false }); return }
    const commented = /^#\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if (commented) out.push({ name: commented[1], value: commented[2].trim(), line: i + 1, commented: true })
  })
  return out
}
