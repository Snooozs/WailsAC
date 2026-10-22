// Replays the SQL of the applied migrations (in folder order) to get the indexes the production database really has.
// Only index-relevant statements are read: CREATE TABLE (primary key), CREATE [UNIQUE] INDEX, DROP INDEX, DROP TABLE,
// ALTER TABLE ... RENAME TO, ADD/DROP CONSTRAINT (primary key and unique). Everything else is ignored.

export type DbIndex = { name: string; columns: string[]; unique: boolean; primary: boolean; partial: boolean }
export type DbTable = { name: string; indexes: Map<string, DbIndex> }

const ident = '"([^"]+)"'
const cols = (s: string): string[] => [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1])

export function replayMigrations(migrations: ReadonlyArray<{ name: string; sql: string }>): Map<string, DbTable> {
  const tables = new Map<string, DbTable>()
  const table = (name: string) => { let t = tables.get(name); if (!t) { t = { name, indexes: new Map() }; tables.set(name, t) } return t }
  const dropByName = (name: string) => { for (const t of tables.values()) t.indexes.delete(name) }
  for (const { sql: raw } of [...migrations].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = raw.replace(/--.*$/gm, '')
    for (const stmt of sql.split(/;\s*$/m)) {
      const s = stmt.trim()
      let m = new RegExp(`^CREATE TABLE ${ident}\\s*\\(([\\s\\S]*)\\)$`).exec(s)
      if (m) {
        const t = table(m[1])
        for (const pk of m[2].matchAll(new RegExp(`CONSTRAINT ${ident} PRIMARY KEY \\(([^)]*)\\)`, 'g'))) t.indexes.set(pk[1], { name: pk[1], columns: cols(pk[2]), unique: true, primary: true, partial: false })
        continue
      }
      m = new RegExp(`^CREATE (UNIQUE )?INDEX (?:IF NOT EXISTS )?${ident}\\s+ON\\s+${ident}\\s*(?:USING \\w+\\s*)?\\(([^)]*)\\)([\\s\\S]*)$`).exec(s)
      if (m) {
        table(m[3]).indexes.set(m[2], { name: m[2], columns: cols(m[4]), unique: Boolean(m[1]), primary: false, partial: /\bWHERE\b/i.test(m[5]) })
        continue
      }
      m = new RegExp(`^DROP INDEX (?:IF EXISTS )?${ident}`).exec(s)
      if (m) { dropByName(m[1]); continue }
      m = new RegExp(`^DROP TABLE (?:IF EXISTS )?${ident}`).exec(s)
      if (m) { tables.delete(m[1]); continue }
      m = new RegExp(`^ALTER TABLE ${ident}\\s+RENAME TO\\s+${ident}`).exec(s)
      if (m) { const t = tables.get(m[1]); if (t) { tables.delete(m[1]); t.name = m[2]; tables.set(m[2], t) } continue }
      m = new RegExp(`^ALTER TABLE ${ident}\\s+ADD CONSTRAINT ${ident}\\s+(PRIMARY KEY|UNIQUE)\\s*\\(([^)]*)\\)`).exec(s)
      if (m) { table(m[1]).indexes.set(m[2], { name: m[2], columns: cols(m[4]), unique: true, primary: m[3] === 'PRIMARY KEY', partial: false }); continue }
      m = new RegExp(`^ALTER TABLE ${ident}\\s+DROP CONSTRAINT\\s+${ident}`).exec(s)
      if (m) { tables.get(m[1])?.indexes.delete(m[2]); continue }
    }
  }
  return tables
}

/** Index signatures independent of names: `unique|plain:col1,col2`, with `:partial` for an index that has a WHERE clause (schema.prisma cannot express those). */
export const signature = (i: { columns: string[]; unique: boolean; primary?: boolean; partial?: boolean }): string => `${i.unique || i.primary ? 'unique' : 'plain'}:${i.columns.join(',')}${i.partial ? ':partial' : ''}`
