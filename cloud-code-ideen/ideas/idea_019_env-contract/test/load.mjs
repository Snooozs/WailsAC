// ENV_SRC points the tests at a deliberately broken copy of src/ (see mutations.test.mjs).
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'

const base = process.env.ENV_SRC ? pathToFileURL(`${process.env.ENV_SRC}/`).href : new URL('../src/', import.meta.url).href
const load = (name) => import(new URL(`${name}.ts`, base).href)
export const { referencesIn, scalar, parseCompose } = await load('compose')
export const { parseDotenv } = await load('dotenv')
export const { parseDockerfile } = await load('dockerfile')
export const { readsIn, scanReads, mentionedIn } = await load('reads')
export const { fsRepo, memoryRepo, lineOf, evidenceFor, isTestFile } = await load('repo')
export const { SERVICES, PATHS, EXTENSIONS, LIBRARY_ENV, DOWNSTREAM_DEFAULT, PLATFORM, prismaEnvIn, hasRealDefault, inventory, checkContract } = await load('contract')
export const { InputError, readInput } = await load('input')
export const { findingKey, baselineOf, againstBaseline, summaryOf, formatText, formatMarkdown, formatJson } = await load('report')

export const REPO_ROOT = new URL('../../../../', import.meta.url).pathname.replace(/\/$/, '')
export const realRepoAvailable = existsSync(`${REPO_ROOT}/Panel/docker-compose.prod.yml`) && existsSync(`${REPO_ROOT}/Panel/.env.production.example`)
