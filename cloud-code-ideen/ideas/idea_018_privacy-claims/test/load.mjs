// PRIVACY_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { importPanelModule } from '../../../tools/load-panel-module.mjs'

const base = process.env.PRIVACY_SRC ? pathToFileURL(`${process.env.PRIVACY_SRC}/`).href : new URL('../src/', import.meta.url).href
const load = (name) => import(new URL(`${name}.ts`, base).href)
export const { itemsOf, fingerprint, textOf } = await load('privacy')
export const { fsRepo, memoryRepo, lineOf, evidenceFor, isTestFile } = await load('repo')
export const { CHECKS, runCheck, runAll, PATHS } = await load('checks')
export const { hostsIn, scanHosts, isLoopback } = await load('hosts')
export const { personalColumnCandidates } = await load('inventory')
export const { audit } = await load('audit')
export const { formatText, formatMarkdown, formatJson } = await load('report')
export const { LEDGER, EXPECTED, COLUMNS, GAP_FINDING } = await load('ledger')
export const { HOSTS } = await load('hosts-table')
export const { parseSchema, relations, fieldNames, modelNamed, missingFields, columnType, hasRelationAttribute } = await load('schema')

export const REPO_ROOT = new URL('../../../../', import.meta.url).pathname.replace(/\/$/, '')
export const realRepoAvailable = existsSync(`${REPO_ROOT}/Panel/apps/web/lib/privacy-content.ts`) && existsSync(`${REPO_ROOT}/Panel/packages/database/prisma/schema.prisma`)
export const realItems = async () => {
  const { PRIVACY_SECTIONS } = await importPanelModule(`${REPO_ROOT}/Panel/apps/web/lib/privacy-content.ts`)
  return itemsOf(PRIVACY_SECTIONS)
}
