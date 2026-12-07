import { readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { createClient, type FetchLike } from '@localness/sdk'
import { prepareStateDir, writeJson } from '@localness/sdk/review'
import {
  findConfigFile,
  loadConfig,
  type LoadedConfig,
} from '@localness/sdk/sync'
import { version } from '../package.json'
import { ENV_FILE, TOKEN_ENV, findEnvToken } from './env'

export interface CliIo {
  cwd: string
  env: Record<string, string | undefined>
  stdout(text: string): void
  stderr(text: string): void
  /** Asks the person at the terminal; absent when nobody can answer. */
  prompt?(question: string): Promise<string>
  fetch?: FetchLike
  /** Where `skill install --global` installs; default the user's home folder. */
  home?: string
}

/**
 * Exit codes: 0 done, 1 `diff` found differences or `pull`/`sync` left keys
 * for a person (unrouted, duplicate), 2 failed.
 */
export const EXIT_DIFFERENT = 1
export const EXIT_ERROR = 2

export const OPTIONS = {
  config: { type: 'string' },
  keys: { type: 'string' },
  except: { type: 'string' },
  groups: { type: 'string' },
  'except-groups': { type: 'string' },
  'keys-file': { type: 'string' },
  'except-file': { type: 'string' },
  'from-review': { type: 'string' },
  full: { type: 'boolean' },
  'include-local-only': { type: 'boolean' },
  locales: { type: 'string' },
  prune: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  json: { type: 'boolean' },
  'base-url': { type: 'string' },
  project: { type: 'string' },
  dir: { type: 'string' },
  into: { type: 'string' },
  pattern: { type: 'string' },
  format: { type: 'string' },
  force: { type: 'boolean' },
  agent: { type: 'string' },
  'agents-md': { type: 'boolean' },
  root: { type: 'string' },
  global: { type: 'boolean' },
  release: { type: 'string' },
  none: { type: 'boolean' },
  use: { type: 'boolean' },
  match: { type: 'string' },
  timeout: { type: 'string' },
  open: { type: 'string' },
  kind: { type: 'string' },
  yes: { type: 'boolean', short: 'y' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const

export type CliValues = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>
>['values']

export function list(value: string | undefined) {
  if (value === undefined) return undefined
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : undefined
}

export function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** Config problems the comparison found; they never stop a command. */
export function printWarnings(io: CliIo, warnings: readonly string[]) {
  for (const warning of warnings) io.stderr(`localness: ${warning}\n`)
}

export async function readToken(io: CliIo, dir: string) {
  const token = await findEnvToken(dir, io.env)
  if (!token) {
    throw new Error(
      `Set ${TOKEN_ENV} to a Localness API token in ${join(dir, ENV_FILE)} or the environment.`,
    )
  }
  return token
}

const AGENT_ENV = 'LOCALNESS_AGENT'

/** Variables coding agents set in the shells they run; their value is not checked. */
const AGENT_MARKERS = [
  'AI_AGENT',
  'CLAUDECODE',
  'CURSOR_AGENT',
  'COPILOT_CLI',
  'CODEX_SANDBOX',
  'GEMINI_CLI',
]

/**
 * `cli/<version>`, plus `; agent` when an agent runs it, so the project's
 * history can tell. `LOCALNESS_AGENT=1` or `0` overrides the detection.
 */
export function clientOf(env: CliIo['env']) {
  const flag = env[AGENT_ENV]
  const agent =
    flag !== undefined && flag !== ''
      ? flag !== '0'
      : AGENT_MARKERS.some((name) => env[name])
  return `cli/${version}${agent ? '; agent' : ''}`
}

export async function loadProject(io: CliIo, values: CliValues) {
  const path = values.config ?? (await findConfigFile(io.cwd))
  if (!path) {
    throw new Error(
      'No localness.config.json here or above; run "localness init" first.',
    )
  }
  const loaded = await loadConfig(path)
  const client = createClient({
    baseUrl: loaded.config.baseUrl,
    token: await readToken(io, loaded.root),
    project: loaded.config.project,
    client: clientOf(io.env),
    fetch: io.fetch,
  })
  return { loaded, client }
}

/** A path relative to the working directory with `/` separators, for output. */
export function cwdPath(io: CliIo, path: string) {
  return relative(io.cwd, path).split(sep).join('/')
}

/** The config file used, relative to the working directory, for JSON output. */
export function configField(io: CliIo, loaded: LoadedConfig) {
  return cwdPath(io, loaded.path)
}

/** `*` matches any run of characters, `?` one; the whole key must match. */
export function globToRegExp(glob: string) {
  const source = glob
    .split('')
    .map((char) =>
      char === '*'
        ? '.*'
        : char === '?'
          ? '.'
          : char.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
    )
    .join('')
  return new RegExp(`^${source}$`)
}

/** Key names, one per line or as a JSON array. */
export async function readKeyFile(io: CliIo, path: string) {
  const source = (await readFile(resolve(io.cwd, path), 'utf8')).trim()
  const names: unknown = source.startsWith('[')
    ? JSON.parse(source)
    : source.split(/\r?\n/)
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
    throw new Error(`${path} must list key names.`)
  }
  return names.map((name: string) => name.trim()).filter(Boolean)
}

/** The keys `--keys` or `--keys-file` name; undefined when neither is given. */
export async function requestedKeys(io: CliIo, values: CliValues) {
  const file = values['keys-file']
  if (file === undefined) return list(values.keys)
  if (values.keys !== undefined) {
    throw new Error('Pass --keys or --keys-file, not both.')
  }
  const keys = await readKeyFile(io, file)
  if (keys.length === 0) throw new Error(`${file} lists no keys.`)
  return keys
}

/** Writes `value` to `.localness/<sub>/<prefix>-<time>.json`, dropping files older than a day there. */
export async function writeStateFile(
  io: CliIo,
  root: string,
  sub: string,
  prefix: string,
  value: unknown,
  now = new Date(),
) {
  const dir = await prepareStateDir(root, sub, now.getTime())
  const path = join(
    dir,
    `${prefix}-${now.toISOString().replace(/[:.]/g, '-')}.json`,
  )
  await writeJson(path, value)
  return cwdPath(io, path)
}

/** How many items an array that grows with the project shows in `--json` output. */
export const SHOWN = 20

/** Cuts an array of a JSON document; see `printBounded`. */
export type Cap = <T>(items: readonly T[]) => T[]

/**
 * Prints the document `build` makes with every growing array passed through
 * `cap`. Past `SHOWN` items an array is cut, and the whole document goes to
 * `.localness/output/`, named by `fullPath`. `--full` prints it whole instead.
 */
export async function printBounded(
  io: CliIo,
  values: CliValues,
  root: string,
  command: string,
  build: (cap: Cap) => object,
) {
  const print = (doc: object) => io.stdout(`${JSON.stringify(doc, null, 2)}\n`)
  const full = { ...build((items) => [...items]), fullPath: null }
  if (values.full) return print(full)
  let capped = false
  const doc = build((items) => {
    if (items.length > SHOWN) capped = true
    return items.slice(0, SHOWN)
  })
  const fullPath = capped
    ? await writeStateFile(io, root, 'output', command, full)
    : null
  print({ ...doc, fullPath })
}
