import type { CfgCommand } from './cfg-parse.ts'

export type AceVerdict =
  | { allowed: true; via: 'direct' | 'inherited'; line: number | null; where: string | null; chain: string[] }
  | { allowed: false; reason: 'missing' | 'denied'; line: number | null; where: string | null; chain: string[] }

type AceRule = { principal: string; object: string; allow: boolean; line: number; file: string; index: number }
type PrincipalEdge = { child: string; parent: string; line: number; index: number }

function normalizeObject(object: string): string {
  return object.trim().toLowerCase()
}

/** True when `rule` covers `object` (an ACE on `command` covers `command.quit`). */
function objectCovers(ruleObject: string, object: string): boolean {
  return object === ruleObject || object.startsWith(`${ruleObject}.`)
}

/**
 * Small approximation of FXServer's ACL evaluation for one question: "does this principal hold
 * this object?". It honours add_ace/remove_ace and add_principal/remove_principal in file order,
 * resolves inheritance breadth-first, lets a deny at the same distance win over an allow, and
 * treats every principal as inheriting `builtin.everyone`.
 * Not verified against the engine; Wails' own runtime probe stays the authority.
 */
export function createAclModel(commands: CfgCommand[], stopBeforeIndex = Infinity) {
  const rules: AceRule[] = []
  const edges: PrincipalEdge[] = []
  commands.forEach((command, index) => {
    if (index >= stopBeforeIndex) return
    if (command.name === 'add_ace' && command.args.length >= 3) {
      const [principal, object, verdict] = command.args
      const v = verdict.toLowerCase()
      if (v === 'allow' || v === 'deny') {
        rules.push({ principal, object: normalizeObject(object), allow: v === 'allow', line: command.line, file: command.file, index })
      }
    } else if (command.name === 'remove_ace' && command.args.length >= 3) {
      const [principal, object, verdict] = command.args
      const allow = verdict.toLowerCase() === 'allow'
      for (let i = rules.length - 1; i >= 0; i--) {
        if (rules[i].principal === principal && rules[i].object === normalizeObject(object) && rules[i].allow === allow) {
          rules.splice(i, 1)
          break
        }
      }
    } else if (command.name === 'add_principal' && command.args.length >= 2) {
      edges.push({ child: command.args[0], parent: command.args[1], line: command.line, index })
    } else if (command.name === 'remove_principal' && command.args.length >= 2) {
      const at = edges.findIndex((edge) => edge.child === command.args[0] && edge.parent === command.args[1])
      if (at >= 0) edges.splice(at, 1)
    }
  })

  function evaluate(principal: string, object: string): AceVerdict {
    const target = normalizeObject(object)
    const parentsOf = (name: string) => {
      const parents = edges.filter((edge) => edge.child === name).map((edge) => edge.parent)
      if (name !== 'builtin.everyone') parents.push('builtin.everyone')
      return parents
    }
    let frontier = [principal]
    const visited = new Set<string>(frontier)
    const chain = [principal]
    for (let distance = 0; frontier.length > 0; distance++) {
      const here = rules.filter((rule) => frontier.includes(rule.principal) && objectCovers(rule.object, target))
      const deny = here.find((rule) => !rule.allow)
      if (deny) return { allowed: false, reason: 'denied', line: deny.line, where: `${deny.file}:${deny.line}`, chain }
      const allow = here.find((rule) => rule.allow)
      if (allow) {
        return { allowed: true, via: distance === 0 ? 'direct' : 'inherited', line: allow.line, where: `${allow.file}:${allow.line}`, chain }
      }
      const next: string[] = []
      for (const name of frontier) {
        for (const parent of parentsOf(name)) {
          if (!visited.has(parent)) {
            visited.add(parent)
            next.push(parent)
            chain.push(parent)
          }
        }
      }
      frontier = next
    }
    return { allowed: false, reason: 'missing', line: null, where: null, chain }
  }

  return { evaluate }
}
