// What an operation does to the table it touches: the strongest lock it takes, whether it rewrites the table, scans it
// or builds an index. The values are what PostgreSQL 16 reports (test/locks.test.mjs runs every case in a transaction
// and reads pg_locks and relfilenode); this file only has to agree with those measurements.
import type { Op } from './classify.ts'

export type LockMode = 'none' | 'AccessShare' | 'RowShare' | 'RowExclusive' | 'ShareUpdateExclusive' | 'Share' | 'ShareRowExclusive' | 'Exclusive' | 'AccessExclusive'
export type Rewrite = 'yes' | 'no' | 'depends'

export interface LockProfile {
  mode: LockMode
  rewrite: Rewrite
  /** Reads every row (constraint validation) while holding the lock. */
  scan: boolean
  /** Builds an index while holding the lock. */
  build: boolean
}

export const LOCK_ORDER: LockMode[] = ['none', 'AccessShare', 'RowShare', 'RowExclusive', 'ShareUpdateExclusive', 'Share', 'ShareRowExclusive', 'Exclusive', 'AccessExclusive']

/** A lock mode that conflicts with the RowExclusive lock every INSERT, UPDATE and DELETE takes. */
export const blocksWrites = (mode: LockMode) => LOCK_ORDER.indexOf(mode) >= LOCK_ORDER.indexOf('Share')
export const blocksReads = (mode: LockMode) => mode === 'AccessExclusive'

const none: LockProfile = { mode: 'none', rewrite: 'no', scan: false, build: false }
const p = (mode: LockMode, extra: Partial<LockProfile> = {}): LockProfile => ({ mode, rewrite: 'no', scan: false, build: false, ...extra })

export function lockProfile(op: Op): LockProfile {
  const d = op.detail
  switch (op.kind) {
    case 'create_index': return d.concurrently ? p('ShareUpdateExclusive', { build: true }) : p('Share', { build: true })
    case 'drop_index': return d.concurrently ? p('ShareUpdateExclusive') : p('AccessExclusive')
    case 'add_column': {
      const rewrite: Rewrite = d.generated || d.defaultVolatility === 'volatile' ? 'yes' : d.defaultVolatility === 'unknown' ? 'depends' : 'no'
      return p('AccessExclusive', { rewrite })
    }
    case 'alter_column_type': return p('AccessExclusive', { rewrite: 'depends' })
    case 'set_not_null': return p('AccessExclusive', { scan: true })
    case 'add_constraint':
      if (d.constraintKind === 'foreign_key') return p('ShareRowExclusive', { scan: !d.notValid })
      if (d.constraintKind === 'check') return p('AccessExclusive', { scan: !d.notValid })
      if (d.constraintKind === 'unique' || d.constraintKind === 'primary_key' || d.constraintKind === 'exclude') return p('AccessExclusive', { build: !d.usingIndex })
      return p('AccessExclusive')
    case 'validate_constraint': return p('ShareUpdateExclusive', { scan: true })
    case 'drop_column': case 'drop_not_null': case 'set_default': case 'drop_default': case 'drop_constraint':
    case 'rename_column': case 'rename_table': case 'rename_constraint': case 'drop_table': case 'truncate':
      return p('AccessExclusive')
    case 'update': case 'insert': case 'delete': return p('RowExclusive')
    default: return none
  }
}
