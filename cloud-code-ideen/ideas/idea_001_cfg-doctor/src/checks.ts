import { createAclModel } from './ace.ts'
import { parseCfg, type CfgCommand, type ParseOptions } from './cfg-parse.ts'

export const RESOURCE_NAME = 'Wails'

export type Severity = 'error' | 'warning' | 'info'

export type Finding = {
  id: string
  severity: Severity
  title: string
  detail: string
  fix?: string
  /** `file:line` of the most relevant configuration line, when there is one. */
  where?: string
}

export type DiagnoseResult = {
  findings: Finding[]
  summary: { errors: number; warnings: number; infos: number }
  /** True when no error was found. Warnings and infos never flip it. */
  likelyReady: boolean
  /** Lines in the order FXServer would execute them after exec expansion. */
  executedCommandCount: number
  /** Copy-paste block that fixes every permission/order finding, present only when one exists. */
  suggestedBlock?: string
}

export const SUGGESTED_BLOCK = [
  `add_ace resource.${RESOURCE_NAME} command allow`,
  `add_unsafe_child_process_permission "${RESOURCE_NAME}"`,
  `add_unsafe_worker_permission "${RESOURCE_NAME}"`,
  '',
  `ensure ${RESOURCE_NAME}`,
].join('\n')

const BLOCK_FINDING_IDS = /^W(00[1235]|010|011|02[01])/

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 }
const START_COMMANDS = new Set(['ensure', 'start', 'restart'])

function at(command: CfgCommand | undefined): string | undefined {
  return command ? `${command.file}:${command.line}` : undefined
}

function sameName(a: string | undefined, b: string): boolean {
  return a === b
}

function insensitiveNameMatch(a: string | undefined, b: string): boolean {
  return typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
}

export type DiagnoseOptions = ParseOptions & {
  /** Dashboard facts the cfg alone cannot show. Everything is optional; unknown means "not checked". */
  panel?: { disableNpcPopulation?: boolean }
}

export function diagnose(text: string, options: DiagnoseOptions = {}): DiagnoseResult {
  const parsed = parseCfg(text, options)
  const commands = parsed.commands
  const findings: Finding[] = []
  const add = (finding: Finding) => findings.push(finding)

  const starts = commands
    .map((command, index) => ({ command, index }))
    .filter(({ command }) => START_COMMANDS.has(command.name) && command.args[0] !== undefined)
  const exactStarts = starts.filter(({ command }) => sameName(command.args[0], RESOURCE_NAME))
  const wrongCaseStarts = starts.filter(
    ({ command }) => insensitiveNameMatch(command.args[0], RESOURCE_NAME) && !sameName(command.args[0], RESOURCE_NAME),
  )
  const firstStart = exactStarts.find(({ command }) => command.name !== 'restart')
  const firstStartIndex = firstStart ? firstStart.index : Infinity

  // ---- ensure / start -------------------------------------------------------------------------
  if (!firstStart) {
    if (wrongCaseStarts.length > 0) {
      const wrong = wrongCaseStarts[0].command
      add({
        id: 'W021',
        severity: 'error',
        title: `Resource name is spelled "${wrong.args[0]}", the folder must be exactly "${RESOURCE_NAME}"`,
        detail:
          'FXServer resolves resource names by folder name. Wails also refuses to run when its folder was renamed, because a renamed copy is treated as manipulation.',
        fix: `Use "ensure ${RESOURCE_NAME}" and keep the folder named ${RESOURCE_NAME}.`,
        where: at(wrong),
      })
    } else {
      add({
        id: 'W020',
        severity: 'error',
        title: `No "ensure ${RESOURCE_NAME}" line found`,
        detail: 'Without it FXServer never starts the resource. If the line lives in an exec\'d file, pass that file too.',
        fix: `Add "ensure ${RESOURCE_NAME}" below the three permission lines.`,
      })
    }
  } else {
    if (exactStarts.filter(({ command }) => command.name !== 'restart').length > 1) {
      add({
        id: 'W022',
        severity: 'warning',
        title: `"${RESOURCE_NAME}" is started more than once`,
        detail: 'A second ensure/start restarts or re-uses the resource. Keep exactly one line.',
        where: at(exactStarts[1].command),
      })
    }
    if (firstStart.command.name === 'start') {
      add({
        id: 'W023',
        severity: 'info',
        title: 'The resource is started with "start" instead of "ensure"',
        detail: '"ensure" is the documented form and also recovers a stopped resource.',
        fix: `Use "ensure ${RESOURCE_NAME}".`,
        where: at(firstStart.command),
      })
    }
  }

  // ---- command ACE ----------------------------------------------------------------------------
  const aclBefore = createAclModel(commands, firstStartIndex)
  const aclAll = createAclModel(commands)
  const aceBefore = aclBefore.evaluate(`resource.${RESOURCE_NAME}`, 'command')
  const aceAll = aclAll.evaluate(`resource.${RESOURCE_NAME}`, 'command')
  const aceNearMiss = commands.find(
    (command) =>
      command.name === 'add_ace' &&
      insensitiveNameMatch(command.args[0], `resource.${RESOURCE_NAME}`) &&
      command.args[0] !== `resource.${RESOURCE_NAME}`,
  )

  if (aceBefore.allowed) {
    if (aceBefore.via === 'inherited') {
      add({
        id: 'W004',
        severity: 'info',
        title: 'The command permission comes from inheritance, not from a direct line',
        detail: `Granted through ${aceBefore.chain.slice(1).join(' → ') || 'a parent principal'}. That works, but the check here is an approximation; the startup message of Wails is authoritative.`,
        where: aceBefore.where ?? undefined,
      })
    }
  } else if (aceBefore.reason === 'denied') {
    add({
      id: 'W003',
      severity: 'error',
      title: `"command" is explicitly denied for resource.${RESOURCE_NAME}`,
      detail: 'A deny wins over an allow. Wails stops itself when it cannot use the command permission.',
      fix: `Remove the deny or add "add_ace resource.${RESOURCE_NAME} command allow" in a way that is not overridden.`,
      where: aceBefore.where ?? undefined,
    })
  } else if (aceAll.allowed && firstStart) {
    add({
      id: 'W002',
      severity: 'error',
      title: `The command permission is set after "ensure ${RESOURCE_NAME}"`,
      detail:
        'Wails checks the permission once when it starts. A line below the ensure comes too late, so protection stays closed even though the line exists.',
      fix: `Move "add_ace resource.${RESOURCE_NAME} command allow" above "ensure ${RESOURCE_NAME}" and restart FXServer completely.`,
      where: aceAll.where ?? undefined,
    })
  } else if (aceNearMiss) {
    add({
      id: 'W005',
      severity: 'error',
      title: `The permission is written for "${aceNearMiss.args[0]}" but the resource is named "resource.${RESOURCE_NAME}"`,
      detail: 'Principal names are case-sensitive; a different spelling grants nothing.',
      fix: `add_ace resource.${RESOURCE_NAME} command allow`,
      where: at(aceNearMiss),
    })
  } else {
    add({
      id: 'W001',
      severity: 'error',
      title: 'The command permission is missing',
      detail: 'Wails stops itself at boot and refuses every join when it cannot use the command permission.',
      fix: `add_ace resource.${RESOURCE_NAME} command allow`,
    })
  }

  // ---- unsafe permissions ---------------------------------------------------------------------
  const unsafe: { name: string; id: string; label: string; why: string }[] = [
    {
      name: 'add_unsafe_child_process_permission',
      id: 'W010',
      label: 'child-process permission',
      why: 'Wails runs its integrity, debug-tool and installer helpers as child processes.',
    },
    {
      name: 'add_unsafe_worker_permission',
      id: 'W011',
      label: 'worker permission',
      why: 'Wails starts an isolated worker for the shared-script installer.',
    },
  ]
  for (const permission of unsafe) {
    const lines = commands
      .map((command, index) => ({ command, index }))
      .filter(({ command }) => command.name === permission.name)
    const exact = lines.filter(({ command }) => sameName(command.args[0], RESOURCE_NAME))
    const near = lines.find(({ command }) => insensitiveNameMatch(command.args[0], RESOURCE_NAME) && !sameName(command.args[0], RESOURCE_NAME))
    const before = exact.find(({ index }) => index < firstStartIndex)
    if (before) continue
    if (exact.length > 0 && firstStart) {
      add({
        id: `${permission.id}b`,
        severity: 'error',
        title: `The ${permission.label} is set after "ensure ${RESOURCE_NAME}"`,
        detail: `${permission.why} FXServer applies these permissions when the process starts, so the line must be above the ensure and the whole FXServer must be restarted.`,
        fix: `Move ${permission.name} "${RESOURCE_NAME}" above "ensure ${RESOURCE_NAME}".`,
        where: at(exact[0].command),
      })
    } else if (near) {
      add({
        id: `${permission.id}c`,
        severity: 'error',
        title: `The ${permission.label} names "${near.command.args[0]}", not "${RESOURCE_NAME}"`,
        detail: 'The resource name must match the folder exactly.',
        fix: `${permission.name} "${RESOURCE_NAME}"`,
        where: at(near.command),
      })
    } else {
      add({
        id: permission.id,
        severity: 'error',
        title: `The ${permission.label} is missing`,
        detail: permission.why,
        fix: `${permission.name} "${RESOURCE_NAME}"`,
      })
    }
  }

  // ---- onesync --------------------------------------------------------------------------------
  const onesyncSettings = commands.filter(
    (command) => ['set', 'setr', 'sets'].includes(command.name) && command.args[0]?.toLowerCase() === 'onesync',
  )
  const lastOnesync = onesyncSettings[onesyncSettings.length - 1]
  if (lastOnesync) {
    const value = (lastOnesync.args[1] ?? '').toLowerCase()
    if (['off', 'false', '0', 'legacy'].includes(value)) {
      add({
        id: 'W030',
        severity: 'error',
        title: `OneSync is set to "${lastOnesync.args[1] ?? ''}"`,
        detail:
          'The Wails manifest declares OneSync as a dependency (fxmanifest.lua: dependencies { \'/onesync\' }), so FXServer refuses to start the resource at all. The error comes from FXServer, not from Wails.',
        fix: 'set onesync on',
        where: at(lastOnesync),
      })
    }
  } else {
    add({
      id: 'W031',
      severity: 'info',
      title: 'No "set onesync on" line in the checked files',
      detail:
        'txAdmin can enable OneSync in its own settings instead of server.cfg, so this may be fine. Wails cannot start without it (the manifest declares it as a dependency).',
      fix: 'set onesync on',
    })
  }

  // ---- onesync_population (only when the dashboard switch needs it) ---------------------------
  if (options.panel?.disableNpcPopulation === true) {
    const population = commands
      .map((command, index) => ({ command, index }))
      .filter(({ command }) => ['set', 'setr', 'sets'].includes(command.name) && command.args[0]?.toLowerCase() === 'onesync_population')
    const last = population[population.length - 1]
    const value = (last?.command.args[1] ?? '').toLowerCase()
    if (!last || value !== 'false') {
      add({
        id: 'W032',
        severity: 'error',
        title: '"Disable NPC population" is on in the dashboard, but onesync_population is not set to false',
        detail:
          'Wails stops itself and hard-locks protection when that dashboard switch is on and OneSync population is still active (server.lua, enforceNpcPopulationRequirement).',
        fix: 'set onesync_population false',
        where: last ? at(last.command) : undefined,
      })
    } else if (last.index > firstStartIndex) {
      add({
        id: 'W032b',
        severity: 'error',
        title: 'onesync_population is set to false only after "ensure Wails"',
        detail: 'Wails reads the value when it starts; set it above the ensure line.',
        fix: 'set onesync_population false',
        where: at(last.command),
      })
    }
  }

  // ---- convars that Wails manages -------------------------------------------------------------
  const managed = commands.filter((command) =>
    ['sv_filterrequestcontrol', 'sv_enablenetworkedscriptentitystates', 'sv_enablenetworkedsounds', 'sv_enablenetworkedphoneexplosions'].includes(
      (command.args[0] ?? '').toLowerCase(),
    ) && ['set', 'setr', 'sets'].includes(command.name),
  )
  for (const command of managed) {
    add({
      id: 'W050',
      severity: 'info',
      title: `"${command.args[0]}" is set here and can also be managed by Wails`,
      detail:
        'Depending on the dashboard switches, Wails writes this server-wide convar itself and restores only values it changed. A value you set on purpose stays yours; later changes by another resource are not distinguishable.',
      where: at(command),
    })
  }

  // ---- parser notes ---------------------------------------------------------------------------
  for (const unresolved of parsed.unresolvedExecs) {
    add({
      id: 'W040',
      severity: 'info',
      title: `"exec ${unresolved.path}" was not checked`,
      detail: 'The file was not provided, so lines inside it are invisible to every check above.',
      fix: 'Pass that file as well, or paste its content below the exec line.',
      where: `${unresolved.file}:${unresolved.line}`,
    })
  }
  for (const bad of parsed.malformed) {
    add({
      id: 'W041',
      severity: 'warning',
      title: 'A line has an unterminated quote',
      detail: `FXServer may read the rest of the line differently than intended: ${bad.raw.slice(0, 80)}`,
      where: `${bad.file}:${bad.line}`,
    })
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.id.localeCompare(b.id))
  const summary = {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    infos: findings.filter((f) => f.severity === 'info').length,
  }
  const needsBlock = findings.some((f) => f.severity === 'error' && BLOCK_FINDING_IDS.test(f.id))
  return {
    findings,
    summary,
    likelyReady: summary.errors === 0,
    executedCommandCount: commands.length,
    ...(needsBlock ? { suggestedBlock: SUGGESTED_BLOCK } : {}),
  }
}
