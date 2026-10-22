// `ENV` and `ARG` instructions of a Dockerfile: what the image itself provides to the process.
export interface DockerEnv { env: Record<string, string>; args: string[] }

export function parseDockerfile(text: string): DockerEnv {
  const env: Record<string, string> = {}
  const args: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const e = /^ENV\s+(.*)$/.exec(line)
    if (e) {
      const pairs = [...e[1].matchAll(/(?<=^|\s)([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|\S*)/g)]
      if (pairs.length) for (const p of pairs) env[p[1]] = p[2].replace(/^"|"$/g, '')
      else { const old = /^([A-Za-z_][A-Za-z0-9_]*)\s+(.*)$/.exec(e[1]); if (old) env[old[1]] = old[2] }
      continue
    }
    const a = /^ARG\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/.exec(line)
    if (a) args.push(a[1])
  }
  return { env, args }
}
