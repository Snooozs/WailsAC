// Reads the structure of a PostgreSQL database from its catalog: enums, columns, constraints, indexes. The queries return
// JSON, one document per database; PostgreSQL formats every type, default expression, constraint and index definition itself.

export interface CatalogEnum { name: string; values: string[] }
export interface CatalogColumn { table: string; column: string; type: string; notNull: boolean; default: string | null; identity: string; generated: string }
export interface CatalogConstraint { table: string; name: string; type: string; def: string }
export interface CatalogIndex { table: string; name: string; unique: boolean; primary: boolean; def: string }
export interface Catalog { enums: CatalogEnum[]; columns: CatalogColumn[]; constraints: CatalogConstraint[]; indexes: CatalogIndex[] }

export const CATALOG_SQL = `
SELECT json_build_object(
  'enums', COALESCE((SELECT json_agg(json_build_object('name', s.name, 'values', s.vals) ORDER BY s.name)
    FROM (SELECT t.typname AS name, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS vals
          FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname = 'public' GROUP BY t.typname) s), '[]'::json),
  'columns', COALESCE((SELECT json_agg(json_build_object('table', c.relname, 'column', a.attname, 'type', format_type(a.atttypid, a.atttypmod),
          'notNull', a.attnotnull, 'default', pg_get_expr(d.adbin, d.adrelid), 'identity', a.attidentity::text, 'generated', a.attgenerated::text) ORDER BY c.relname, a.attname)
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped), '[]'::json),
  'constraints', COALESCE((SELECT json_agg(json_build_object('table', c.relname, 'name', con.conname, 'type', con.contype::text, 'def', pg_get_constraintdef(con.oid)) ORDER BY c.relname, con.conname)
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'), '[]'::json),
  'indexes', COALESCE((SELECT json_agg(json_build_object('table', t.relname, 'name', i.relname, 'unique', x.indisunique, 'primary', x.indisprimary, 'def', pg_get_indexdef(x.indexrelid)) ORDER BY t.relname, i.relname)
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'), '[]'::json)
)::text`

export function readCatalog(run: (sql: string, options: { db: string }) => string, db: string): Catalog {
  return JSON.parse(run(CATALOG_SQL, { db }).trim()) as Catalog
}
