// Questions about schema.prisma that the checks ask, over the parser copied from idea_017 (test/vendored.test.mjs holds the
// copy equal to the original).
import { attrOf, fieldList, parseSchema, stringArg } from './prisma-schema.ts'
import type { Field, Model, PrismaSchema } from './prisma-schema.ts'

export type { Field, Model, PrismaSchema }
export { parseSchema }

export const SCALAR_TYPES = new Set(['String', 'Int', 'BigInt', 'Boolean', 'DateTime', 'Json', 'Float', 'Decimal', 'Bytes'])

export const modelNamed = (schema: PrismaSchema, name: string): Model | undefined => schema.models.find((m) => m.name === name)
export const fieldNames = (model: Model | undefined): string[] => (model ? model.fields.map((f) => f.name) : [])
export const missingFields = (model: Model | undefined, names: string[]): string[] => names.filter((n) => !fieldNames(model).includes(n))

export interface Relation { model: string; field: string; target: string; onDelete: string }

/** Every relation field that owns the foreign key, with the referential action the schema asks for. */
export function relations(schema: PrismaSchema): Relation[] {
  const out: Relation[] = []
  for (const model of schema.models) {
    for (const field of model.fields) {
      const rel = attrOf(field.attrs, 'relation')
      if (!rel || !fieldList(rel, 'fields') || !schema.models.some((m) => m.name === field.type)) continue
      const arg = rel.args.find((a) => a.name === 'onDelete')
      const onDelete = arg && arg.value.kind === 'ident' ? arg.value.value : field.optional ? 'SetNull' : 'Restrict'
      out.push({ model: model.name, field: field.name, target: field.type, onDelete })
    }
  }
  return out
}

export const hasRelationAttribute = (model: Model): boolean => model.fields.some((f) => attrOf(f.attrs, 'relation') !== undefined)
export const columnType = (field: Field): string => `${field.type}${field.optional ? '?' : ''}${field.list ? '[]' : ''}`
export { attrOf, stringArg }
