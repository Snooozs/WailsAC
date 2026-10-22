// The columns of schema.prisma that can hold something about a person, found by name and type, so that a new one cannot
// appear without somebody deciding whether the privacy policy has to say so. The pattern is a net with holes (a column
// called `handle` slips through), so the list is a prompt to look, not a proof that nothing else is personal.
import type { PrismaSchema } from './schema.ts'
import { columnType } from './schema.ts'

const NAME_PATTERN = /(address|agent|email|name|image|avatar|discord|token|secret|password|hash|content|message|value|identifier|reason|by$|title|url|key|code|metadata|lat$|lon$|coord|position|phone|birth|city|country|location|accountId|actorId)/i
/** `ip` as a word of its own: ip, ipAddress, lastIp, client_ip; not skip, not ipx. */
const IP_WORD = /^ip$|^ip[A-Z_]|[a-z]Ip([A-Z]|$)|_ip(_|$)/
const NEVER_PERSONAL = /(At|Limit|Count|Id)$/
const ALWAYS_PERSONAL = /^(discordId|accountId|actorId)$/

export interface Column { id: string; type: string }

/** Text columns whose name suggests a person, and every Json column (which can hold anything). */
export function personalColumnCandidates(schema: PrismaSchema): Column[] {
  const out: Column[] = []
  for (const model of schema.models) {
    for (const field of model.fields) {
      const candidate = field.type === 'Json'
        || (field.type === 'String' && (NAME_PATTERN.test(field.name) || IP_WORD.test(field.name)) && (!NEVER_PERSONAL.test(field.name) || ALWAYS_PERSONAL.test(field.name)))
      if (candidate) out.push({ id: `${model.name}.${field.name}`, type: columnType(field) })
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}
