// The rules. AGENTS.md rule 4 (production): migrations are additive and backward compatible, nothing is deleted,
// renamed or narrowed that running code or older resources still read, and no default is turned "on" for existing
// licenses. These rules turn that sentence into checks over the operations found by classify.ts.
import { classifyFile } from './classify.ts'
import type { Op } from './classify.ts'
import { blocksReads, blocksWrites, lockProfile } from './locks.ts'
import { preflightQueries } from './preflight.ts'
import type { PreflightQuery } from './preflight.ts'
import { stringValue } from './sql.ts'
import type { Token } from './sql.ts'

export type Severity = 'error' | 'warn' | 'info'

export const RULES: Record<string, string> = {
  M0: 'The file could not be read completely',
  M1: 'Deletes data or schema that running code may still use',
  M2: 'Renames something running code may still use',
  M3: 'Narrows what is allowed (older code or existing rows can fail)',
  M4: 'Holds a lock that blocks traffic while it works',
  M5: 'Writes customer data',
  M6: 'The header says "additive" but the file is not',
  M7: 'Changes policy columns without raising policyRevision',
  M8: 'Contains something the linter cannot classify',
  M9: 'Uses a new enum value in the same transaction',
  M10: 'CREATE INDEX CONCURRENTLY next to other statements',
  M11: 'Controls the transaction itself',
  M12: 'Turns detections or settings on for existing or new licenses',
  ACK: 'An acknowledgement marker is wrong or unused',
}

export interface MigrationFile { name: string; sql: string }

export interface LintOptions {
  /** Migrations whose name sorts before this are historic: findings are kept but never fail. */
  since?: string
  /** Tables whose size makes a long lock a production incident (table names as in the database). */
  largeTables?: Iterable<string>
  /** Whether `policyRevision` already exists. Default: yes for a single file, learned from the history otherwise. */
  policyRevisionIntroduced?: boolean
  policyTable?: string
  policyColumns?: string[]
  policyRevisionColumn?: string
}

export const LARGE_TABLES = ['bans', 'players', 'player_identifiers', 'player_sessions', 'server_logs', 'dev_log_batches', 'audit_events', 'server_metrics', 'ban_identifiers', 'ban_identifier_aliases', 'event_routes']
export const POLICY_TABLE = 'licenses'
export const POLICY_COLUMNS = ['configuration', 'settings', 'gameplayProofEnabled']
export const POLICY_REVISION_COLUMN = 'policyRevision'

export interface Finding {
  rule: string
  severity: Severity
  migration: string
  stmt: number
  line: number
  table?: string
  message: string
  /** Older than `since`: reported, never failing. */
  historic: boolean
  acked: boolean
  ackReason?: string
  /** Read-only SELECTs that say whether this migration will fail on the rows that exist (M3 findings only). */
  preflight?: PreflightQuery[]
}

export interface MigrationAnalysis {
  name: string
  statements: number
  ops: Op[]
  findings: Finding[]
}

export interface LintReport {
  migrations: MigrationAnalysis[]
  findings: Finding[]
  /** Findings that fail the check: not historic, not acknowledged, severity error. */
  failing: Finding[]
}

const ACK_PATTERN = /wails-migration-ok:\s*(\S+)\s*(.*?)\s*(?:\*\/)?\s*$/i

interface Ack { rule: string; reason: string; scope: 'file' | number; line: number; used: boolean; valid: boolean }

function lineCount(token: Token) { return token.text.split('\n').length - 1 }

function readAcks(comments: Token[], statements: { startLine: number; leading: Token[] }[]): Ack[] {
  const acks: Ack[] = []
  const firstStatementStart = statements.length ? statements[0].startLine : Infinity
  const attached = new Map<Token, number>()
  statements.forEach((s, index) => {
    let expected = s.startLine - 1
    for (const c of [...s.leading].reverse()) {
      const end = c.line + lineCount(c)
      if (end !== expected) break
      attached.set(c, index)
      expected = c.line - 1
    }
  })
  for (const c of comments) {
    const m = ACK_PATTERN.exec(c.text.split('\n').find((l) => /wails-migration-ok:/i.test(l)) ?? '')
    if (!m) continue
    const rule = m[1].toUpperCase().replace(/[:,]$/, '')
    const reason = m[2].trim()
    const fileWide = c.line < firstStatementStart
    const target = fileWide ? 'file' : attached.get(c)
    acks.push({ rule, reason, scope: target ?? 'file', line: c.line, used: false, valid: target !== undefined && reason.length >= 8 })
  }
  return acks
}

/** Does this expression switch something on: a JSON text with a true value, a `'true'` literal cast to jsonb or boolean, or the bare value true. */
const turnsKeyOn = (tokens: Token[]): boolean => {
  if (tokens.length === 1 && tokens[0].kind === 'word' && tokens[0].text.toLowerCase() === 'true') return true
  return tokens.some((t, i) => {
    if (t.kind !== 'string' && t.kind !== 'dollar') return false
    const value = stringValue(t)
    if (/:\s*true\b/i.test(value)) return true
    return value.trim().toLowerCase() === 'true' && tokens[i + 1]?.text === '::' && /^(jsonb?|bool(ean)?)$/i.test(tokens[i + 2]?.text ?? '')
  })
}

function assignmentTokens(op: Op, column: string): Token[] {
  const assignments: Token[][] = op.detail.assignments ?? []
  const found = assignments.find((a) => a[0] && (a[0].kind === 'quoted' ? a[0].text.slice(1, -1) : a[0].text.toLowerCase()) === column)
  return found ? found.slice(found[1]?.text === '=' ? 2 : 1) : []
}

export function lintFile(file: MigrationFile, context: { revisionIntroduced: boolean; options: Required<Pick<LintOptions, 'policyTable' | 'policyColumns' | 'policyRevisionColumn'>> & { large: Set<string> } }): { analysis: MigrationAnalysis; revisionIntroduced: boolean } {
  const { options } = context
  const parsed = classifyFile(file.sql)
  const findings: Finding[] = []
  const created = new Set<string>()
  let revisionIntroduced = context.revisionIntroduced
  const add = (op: { stmt: number; line: number }, rule: string, severity: Severity, message: string, table?: string) => {
    findings.push({ rule, severity, migration: file.name, stmt: op.stmt, line: op.line, table, message, historic: false, acked: false })
  }
  const addM3 = (op: Op, severity: Severity, message: string, table?: string) => {
    add(op, 'M3', severity, message, table)
    const queries = preflightQueries(op)
    if (queries.length) findings[findings.length - 1].preflight = queries
  }
  for (const e of parsed.errors) add({ stmt: 0, line: e.line }, 'M0', 'error', `${e.message}; the rest of the file was not analysed`)

  const existing = (table: string | undefined) => Boolean(table) && !created.has(table!)
  const large = (table: string | undefined) => Boolean(table && options.large.has(table))
  const sizeNote = (table: string | undefined) => (large(table) ? ' This table is large.' : '')
  const header = parsed.statements.length ? parsed.statements[0].leading : parsed.comments
  const headerText = header.map((c) => c.text).join('\n')
  const claimsAdditive = /\badditive\b/i.test(headerText) || /nothing (?:is |was |gets )?(?:dropped|deleted|renamed|removed)/i.test(headerText)
  const addedEnumValues: { type: string; value: string; stmt: number }[] = []
  const statementCount = parsed.statements.length

  for (const op of parsed.ops) {
    const isExisting = existing(op.table)
    const t = op.table
    const embedded = op.embedded ? ' (inside a DO block)' : ''
    switch (op.kind) {
      case 'create_table':
        if (t) created.add(t)
        break
      case 'drop_table':
        if (!created.has(op.name!)) add(op, 'M1', 'error', `DROP TABLE \`${op.name}\`${embedded}: the data is gone and running code that reads it fails.${op.detail.ifExists ? ' (IF EXISTS: a no-op if the table is already gone)' : ''}`, t)
        break
      case 'truncate':
        add(op, 'M1', 'error', `TRUNCATE \`${t}\`${embedded} removes every row.`, t)
        break
      case 'delete':
        add(op, 'M1', 'error', `DELETE FROM \`${t}\`${op.detail.hasWhere ? '' : ' without WHERE'}${embedded} removes rows.`, t)
        break
      case 'drop_column':
        if (isExisting) add(op, 'M1', 'error', `DROP COLUMN \`${t}\`.\`${op.column}\`${embedded}: running code that still selects or writes it fails.${op.detail.ifExists ? ' (IF EXISTS: a no-op if the column is already gone)' : ''}`, t)
        break
      case 'drop_type':
        add(op, 'M1', 'error', `DROP TYPE \`${op.name}\`${embedded} removes an enum or type that columns or code may use.`)
        break
      case 'drop_index':
        add(op, 'M1', 'warn', `DROP INDEX \`${op.name}\`${embedded}: no data is lost, but queries that relied on it get slower.${op.detail.ifExists ? ' (IF EXISTS)' : ''}`)
        break
      case 'drop_constraint':
        if (isExisting) add(op, 'M1', 'warn', `DROP CONSTRAINT \`${op.name}\` on \`${t}\`${embedded}: a rule the data was held to is gone.${op.detail.ifExists ? ' (IF EXISTS: a no-op if there is no such constraint)' : ''}`, t)
        break
      case 'rename_column':
        add(op, 'M2', 'error', `RENAME COLUMN \`${t}\`.\`${op.column}\` to \`${op.detail.to}\`: older code and resources still use the old name.`, t)
        break
      case 'rename_table':
        add(op, 'M2', 'error', `RENAME TABLE \`${t}\` to \`${op.detail.to}\`: running code still uses the old name.`, t)
        break
      case 'rename_type':
        add(op, 'M2', 'error', `RENAME TYPE \`${op.name}\`: columns keep working, but code that names the type does not.`)
        break
      case 'rename_value':
        add(op, 'M2', 'error', `RENAME VALUE of enum \`${op.name}\`: rows and older code that use the old value break.`)
        break
      case 'rename_index': case 'rename_constraint':
        add(op, 'M2', 'info', `${op.kind === 'rename_index' ? 'Index' : 'Constraint'} rename \`${op.name}\`: code does not address it by name, tools that do (error mapping by constraint name) may.`, t)
        break
      case 'alter_column_type':
        if (isExisting) {
          addM3(op, 'error', `ALTER COLUMN TYPE \`${t}\`.\`${op.column}\` to ${op.detail.type}${embedded}: existing values must convert, older code may send the old type.`, t)
          add(op, 'M4', large(t) ? 'error' : 'warn', `ALTER COLUMN TYPE takes an access-exclusive lock and may rewrite the table.${sizeNote(t)}`, t)
        }
        break
      case 'set_not_null':
        if (isExisting) {
          addM3(op, 'error', `SET NOT NULL on \`${t}\`.\`${op.column}\`${embedded}: fails if a row has NULL, and older code that writes NULL fails afterwards.`, t)
          add(op, 'M4', large(t) ? 'error' : 'info', `SET NOT NULL scans the table under an access-exclusive lock.${sizeNote(t)}`, t)
        }
        break
      case 'add_column': {
        const d = op.detail
        if (isExisting && d.notNull && !d.hasDefault && !d.generated) addM3(op, 'error', `ADD COLUMN \`${t}\`.\`${op.column}\` NOT NULL without DEFAULT${embedded}: fails when the table has rows, and older code that does not know the column cannot insert.`, t)
        if (isExisting) {
          const profile = lockProfile(op)
          if (profile.rewrite !== 'no') add(op, 'M4', large(t) ? 'error' : 'warn', `ADD COLUMN \`${t}\`.\`${op.column}\` with ${d.generated ? 'a generated value' : d.serial || d.identity ? 'a sequence' : `a ${d.defaultVolatility === 'unknown' ? 'default of unknown volatility' : 'volatile default'} (${d.defaultText})`} ${profile.rewrite === 'yes' ? 'rewrites' : 'may rewrite'} the table under an access-exclusive lock.${sizeNote(t)}`, t)
        }
        if (t === options.policyTable && op.column === options.policyRevisionColumn) revisionIntroduced = true
        break
      }
      case 'add_constraint': {
        const d = op.detail
        if (!isExisting) break
        const label = String(d.constraintKind).replace('_', ' ')
        if (d.constraintKind === 'unique' || d.constraintKind === 'primary_key') addM3(op, 'warn', `ADD ${label.toUpperCase()} on \`${t}\`${embedded}: fails if duplicates exist; afterwards older code that writes a duplicate fails.`, t)
        else if (d.constraintKind === 'foreign_key') addM3(op, 'warn', `ADD FOREIGN KEY on \`${t}\`${d.references ? ` to \`${d.references}\`` : ''}${embedded}: fails if orphans exist; afterwards older code that writes one fails.${d.notValid ? ' (NOT VALID: existing rows are not checked)' : ''}`, t)
        else if (d.constraintKind === 'check') addM3(op, 'warn', `ADD CHECK on \`${t}\`${embedded}: fails if a row violates it; afterwards older code that writes one fails.${d.notValid ? ' (NOT VALID)' : ''}`, t)
        const profile = lockProfile(op)
        if (profile.scan || profile.build) add(op, 'M4', large(t) ? 'error' : 'info', `ADD ${label.toUpperCase()} ${profile.build ? 'builds an index' : 'validates every row'} while holding a ${profile.mode} lock${blocksReads(profile.mode) ? ' (blocks reads and writes)' : blocksWrites(profile.mode) ? ' (blocks writes)' : ''}.${sizeNote(t)}${d.constraintKind === 'foreign_key' || d.constraintKind === 'check' ? ' NOT VALID plus a later VALIDATE CONSTRAINT avoids the long lock.' : ''}`, t)
        break
      }
      case 'create_index': {
        if (op.detail.concurrently && statementCount > 1) add(op, 'M10', 'error', `CREATE INDEX CONCURRENTLY next to ${statementCount - 1} other statement(s): PostgreSQL refuses it when the file reaches the server as one multi-statement string (an implicit transaction). Put it in a file of its own.`, t)
        if (!isExisting) break
        if (op.detail.unique) addM3(op, 'warn', `CREATE UNIQUE INDEX \`${op.name ?? ''}\` on \`${t}\`: fails if duplicates exist; afterwards older code that writes a duplicate fails.`, t)
        if (!op.detail.concurrently) add(op, 'M4', large(t) ? 'error' : 'info', `CREATE INDEX \`${op.name ?? ''}\` on \`${t}\` blocks writes to the table while it builds.${sizeNote(t)} CONCURRENTLY (in a file of its own) avoids that.`, t)
        break
      }
      case 'drop_default':
        if (isExisting) addM3(op, 'warn', `DROP DEFAULT on \`${t}\`.\`${op.column}\`: older code that omits the column now fails if it is NOT NULL.`, t)
        break
      case 'set_default':
        if (t === options.policyTable && options.policyColumns.includes(op.column ?? '') && turnsKeyOn(op.detail.tokens ?? [])) add(op, 'M12', 'error', `The database default of \`${t}\`.\`${op.column}\` switches something on. New licenses must start with everything off (AGENTS.md rule 4).`, t)
        break
      case 'add_enum_value':
        if (op.detail.value !== undefined) addedEnumValues.push({ type: op.name!, value: op.detail.value, stmt: op.stmt })
        break
      case 'update': case 'insert': {
        if (op.kind === 'insert' && !isExisting) break
        add(op, 'M5', 'error', `${op.kind === 'insert' ? 'INSERT INTO' : 'UPDATE'} \`${t}\`${embedded}: a migration that writes customer data needs the owner's say-so for this step (AGENTS.md rule 4).${op.kind === 'update' && !op.detail.hasWhere ? ' No WHERE: every row.' : ''}`, t)
        if (op.kind === 'update' && t === options.policyTable) {
          const columns: string[] = op.detail.setColumns
          for (const column of columns.filter((c) => options.policyColumns.includes(c))) {
            const tokens = assignmentTokens(op, column)
            if (turnsKeyOn(tokens)) add(op, 'M12', 'error', `UPDATE \`${t}\`.\`${column}\` turns a value on for existing licenses. No default is turned on for existing licenses (AGENTS.md rule 4).`, t)
          }
          const touchesPolicy = columns.some((c) => options.policyColumns.includes(c))
          if (touchesPolicy && revisionIntroduced && !columns.includes(options.policyRevisionColumn) && !op.embedded) add(op, 'M7', 'error', `UPDATE \`${t}\` changes ${columns.filter((c) => options.policyColumns.includes(c)).join(', ')} without raising \`${options.policyRevisionColumn}\`. A running resource would receive a changed policy under an old revision.`, t)
        }
        break
      }
      case 'do_block':
        add(op, 'M8', 'warn', 'DO block: the linter cannot know what it does. Operations it spotted inside are listed separately; a human has to read the rest.')
        break
      case 'unknown':
        add(op, 'M8', 'warn', `Statement starting with \`${op.detail.first}\` is not recognised.`)
        break
      case 'select':
        add(op, 'M8', 'info', 'SELECT in a migration: a function call can still change data.')
        break
      case 'transaction':
        add(op, 'M11', 'warn', `${op.detail.statement} inside the file: the migration runner decides where the transaction begins and ends.`)
        break
      default:
        break
    }
  }

  // M9: a value added to an enum cannot be used before the transaction commits.
  for (const added of addedEnumValues) {
    for (const s of parsed.statements.filter((st) => st.index > added.stmt)) {
      for (const [i, tok] of s.tokens.entries()) {
        if (tok.kind !== 'string' || stringValue(tok) !== added.value) continue
        const explicitCast = s.tokens[i + 1]?.text === '::' && (s.tokens[i + 2]?.text.replace(/"/g, '').toLowerCase() === added.type.toLowerCase())
        add({ stmt: s.index, line: s.startLine }, 'M9', explicitCast ? 'error' : 'warn', `'${added.value}' is a value added to enum \`${added.type}\` earlier in this file. PostgreSQL rejects using it before the transaction commits${explicitCast ? '' : ' (if this literal is read as that enum)'}.`)
        break
      }
    }
  }

  // M6: the header claims "additive".
  if (claimsAdditive) {
    const contradicting = findings.filter((f) => f.severity === 'error' && ['M1', 'M2', 'M3', 'M5', 'M12'].includes(f.rule))
    if (contradicting.length) add({ stmt: 0, line: header[0]?.line ?? 1 }, 'M6', 'error', `The header calls the migration additive, but it has ${[...new Set(contradicting.map((f) => f.rule))].join(', ')} findings (first at line ${contradicting[0].line}).`)
  }

  // Acknowledgements: a marker with a reason waives one rule for the statement under it, or for the whole file when it comes first.
  const acks = readAcks(parsed.comments, parsed.statements)
  for (const f of findings) {
    const ack = acks.find((a) => a.valid && a.rule === f.rule && (a.scope === 'file' || a.scope === f.stmt))
    if (ack) { f.acked = true; f.ackReason = ack.reason; ack.used = true }
  }
  for (const a of acks) {
    if (!(a.rule in RULES) || a.rule === 'ACK') add({ stmt: 0, line: a.line }, 'ACK', 'warn', `Acknowledgement names the unknown rule \`${a.rule}\`.`)
    else if (a.reason.length < 8) add({ stmt: 0, line: a.line }, 'ACK', 'error', `Acknowledgement of ${a.rule} gives no reason (at least 8 characters), so it does not count.`)
    else if (a.scope === 'file' && !a.valid) add({ stmt: 0, line: a.line }, 'ACK', 'warn', `Acknowledgement of ${a.rule} is not attached to a statement.`)
    else if (!a.used) add({ stmt: 0, line: a.line }, 'ACK', 'warn', `Acknowledgement of ${a.rule} matches no finding.`)
  }

  return { analysis: { name: file.name, statements: parsed.statements.length, ops: parsed.ops, findings }, revisionIntroduced }
}

export function lint(files: MigrationFile[], options: LintOptions = {}): LintReport {
  const resolved = {
    policyTable: options.policyTable ?? POLICY_TABLE,
    policyColumns: options.policyColumns ?? POLICY_COLUMNS,
    policyRevisionColumn: options.policyRevisionColumn ?? POLICY_REVISION_COLUMN,
    large: new Set(options.largeTables ?? LARGE_TABLES),
  }
  // A single file without history assumes the column exists; a full history learns when it appears.
  let revisionIntroduced = options.policyRevisionIntroduced ?? files.length === 1
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const migrations: MigrationAnalysis[] = []
  for (const file of sorted) {
    const result = lintFile(file, { revisionIntroduced, options: resolved })
    revisionIntroduced = result.revisionIntroduced
    const historic = options.since !== undefined && file.name < options.since
    for (const f of result.analysis.findings) f.historic = historic
    migrations.push(result.analysis)
  }
  const findings = migrations.flatMap((m) => m.findings)
  const failing = findings.filter((f) => f.severity === 'error' && !f.historic && !f.acked)
  return { migrations, findings, failing }
}
