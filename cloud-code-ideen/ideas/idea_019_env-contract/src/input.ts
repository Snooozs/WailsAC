// Reads the three documents the contract is made of (compose file, example, Dockerfiles) from a repository.
import { parseCompose } from './compose.ts'
import { parseDockerfile } from './dockerfile.ts'
import { parseDotenv } from './dotenv.ts'
import { PATHS, SERVICES } from './contract.ts'
import type { ContractInput } from './contract.ts'
import type { Repo } from './repo.ts'

/** The repository cannot be read as a deployment: a file is missing or the compose file has no service in it. */
export class InputError extends Error {}

export function readInput(repo: Repo): { input: ContractInput; notes: string[] } {
  const composeText = repo.read(PATHS.compose)
  const exampleText = repo.read(PATHS.example)
  if (composeText === null) throw new InputError(`cannot read ${PATHS.compose}`)
  if (exampleText === null) throw new InputError(`cannot read ${PATHS.example}`)
  const compose = parseCompose(composeText)
  if (!Object.keys(compose.services).length) throw new InputError(`${PATHS.compose} has no services I can read: ${compose.notes.join('; ')}`)
  const botSpec = SERVICES.find((s) => s.envFile)
  const dockerfiles: ContractInput['dockerfiles'] = {}
  for (const spec of SERVICES) if (spec.dockerfile) dockerfiles[spec.dockerfile] = parseDockerfile(repo.read(spec.dockerfile) ?? '')
  return { input: { repo, compose, example: parseDotenv(exampleText), botExample: parseDotenv(botSpec?.envFile ? repo.read(botSpec.envFile) ?? '' : ''), dockerfiles }, notes: compose.notes }
}
