// Reads schema.prisma as text: models, scalar columns, primary keys, unique and plain indexes, relation foreign keys.
// No Prisma package is needed. What it does not read: native types, views, `@@fulltext`, `@@index(type: ...)` options.

export type Index = { kind: 'pk' | 'unique' | 'index'; columns: string[]; name?: string }
export type Field = { name: string; type: string; list: boolean; optional: boolean; relation: boolean; fkFields: string[]; onDelete: string | null }
export type Model = { name: string; table: string; client: string; fields: Record<string, Field>; indexes: Index[] }
export type Schema = { models: Record<string, Model>; enums: string[] }

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)
const columnsOf = (list: string): string[] => list.split(',').map((c) => c.trim().replace(/\(.*$/, '').trim()).filter(Boolean)

export function parseSchema(text: string): Schema {
  const enums: string[] = []
  for (const m of text.matchAll(/^enum\s+(\w+)\s*\{/gm)) enums.push(m[1])
  const blocks = [...text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)]
  const modelNames = new Set(blocks.map((b) => b[1]))
  const models: Record<string, Model> = {}
  for (const [, name, body] of blocks) {
    const model: Model = { name, table: name, client: lowerFirst(name), fields: {}, indexes: [] }
    for (const raw of body.split('\n')) {
      const line = raw.replace(/\/\/.*$/, '').trim()
      if (!line) continue
      if (line.startsWith('@@')) {
        const map = /^@@map\("([^"]+)"\)/.exec(line)
        if (map) { model.table = map[1]; continue }
        const m = /^@@(id|unique|index)\(\s*\[([^\]]*)\]/.exec(line)
        if (m) {
          const named = /name:\s*"([^"]+)"/.exec(line)
          model.indexes.push({ kind: m[1] === 'id' ? 'pk' : m[1] === 'unique' ? 'unique' : 'index', columns: columnsOf(m[2]), name: named?.[1] })
        }
        continue
      }
      const f = /^(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(line)
      if (!f) continue
      const [, fname, type, list, optional, rest] = f
      const relation = modelNames.has(type)
      const fk = /@relation\([^)]*fields:\s*\[([^\]]*)\]/.exec(rest)
      const onDelete = /onDelete:\s*(\w+)/.exec(rest)?.[1] ?? null
      model.fields[fname] = { name: fname, type, list: Boolean(list), optional: Boolean(optional), relation, fkFields: fk ? columnsOf(fk[1]) : [], onDelete }
      if (!relation) {
        if (/@id\b/.test(rest)) model.indexes.push({ kind: 'pk', columns: [fname] })
        if (/@unique\b/.test(rest)) model.indexes.push({ kind: 'unique', columns: [fname] })
      }
    }
    models[name] = model
  }
  return { models, enums }
}

/** The scalar columns of a model: everything that is not a relation field. */
export const columnsOfModel = (model: Model): string[] => Object.values(model.fields).filter((f) => !f.relation).map((f) => f.name)

/** Prisma names a compound unique selector by joining its columns with an underscore. */
export function compoundUniqueColumns(model: Model, selector: string): string[] | null {
  for (const idx of model.indexes) {
    if ((idx.kind === 'unique' || idx.kind === 'pk') && idx.columns.length > 1 && (idx.name === selector || idx.columns.join('_') === selector)) return idx.columns
  }
  return null
}
