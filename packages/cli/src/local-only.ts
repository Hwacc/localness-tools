import { LocalnessError, type LocalnessClient } from '@localness/sdk'
import {
  compareLocaleFiles,
  type Comparison,
  type DiffEntry,
  type LoadedConfig,
} from '@localness/sdk/sync'
import {
  configField,
  list,
  loadProject,
  plural,
  type CliIo,
  type CliValues,
} from './shared'

const USAGE = `Usage:
  localness local-only [list] [--json]
  localness local-only add <key...>
  localness local-only remove <key...>
  localness local-only adopt [--keys a,b | --except a,b | --none] [--dry-run] [--yes] [--json]`

const SAMPLES = 3
const UNSUPPORTED = 'This Localness server does not support local-only keys.'

/** Keys the project lacks that the locale files have: what a first push would create. */
export function localAddedKeys(entries: readonly DiffEntry[]) {
  const keys = new Set<string>()
  for (const entry of entries) {
    if (entry.kind === 'local-added' && !entry.onPlatform) keys.add(entry.key)
  }
  return [...keys].sort()
}

export function remoteIsEmpty(comparison: Comparison) {
  return Object.values(comparison.platform.texts).every(
    (texts) => Object.keys(texts).length === 0,
  )
}

export function groupKeys(entries: readonly DiffEntry[], keys: string[]) {
  const wanted = new Set(keys)
  const groups = new Map<
    string,
    { dir: string | null; prefix: string; keys: Set<string> }
  >()
  for (const entry of entries) {
    if (!wanted.has(entry.key) || entry.kind !== 'local-added') continue
    const dir = entry.dirs[0] ?? entry.target.dir
    const prefix = /^[^._-]+/.exec(entry.key)?.[0] ?? entry.key
    const id = `${dir}\n${prefix}`
    const group = groups.get(id) ?? { dir, prefix, keys: new Set<string>() }
    group.keys.add(entry.key)
    groups.set(id, group)
  }
  return [...groups.values()]
    .map(({ dir, prefix, keys }) => ({
      dir,
      prefix,
      count: keys.size,
      samples: [...keys].sort().slice(0, SAMPLES),
    }))
    .sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix))
}

/** Stops `push` and `sync` on a project whose first push still has to be chosen. */
export function requireAdopted(comparison: Comparison) {
  const { supported, adoptedAt } = comparison.localOnly
  if (!supported || adoptedAt !== null) return
  const count = localAddedKeys(comparison.entries).length
  if (count === 0) return
  throw new Error(
    `${plural(count, 'key')} in the locale files ${count === 1 ? 'is' : 'are'} not on the remote project, and the project has not chosen what to do with them. Run "localness local-only adopt" to keep them local-only (when the remote already has keys), or "localness local-only adopt --none" to push them normally (when the remote is empty). "push --keys <key>" skips this check.`,
  )
}

async function showList(
  io: CliIo,
  values: CliValues,
  client: LocalnessClient,
  config: string,
) {
  const state = await client.localOnly().catch((error) => {
    if (error instanceof LocalnessError && error.code === 'not-found') {
      throw new Error(UNSUPPORTED)
    }
    throw error
  })
  if (values.json) {
    io.stdout(`${JSON.stringify({ config, ...state }, null, 2)}\n`)
    return 0
  }
  io.stdout(
    state.adoptedAt
      ? `Adopted ${state.adoptedAt}.\n`
      : 'Not adopted yet: "localness local-only adopt" makes the choice.\n',
  )
  io.stdout(
    state.keys.length === 0
      ? 'No local-only keys.\n'
      : `${plural(state.keys.length, 'local-only key')}:\n${state.keys.map((key) => `  ${key}\n`).join('')}`,
  )
  return 0
}

async function change(
  io: CliIo,
  values: CliValues,
  client: LocalnessClient,
  config: string,
  mode: 'add' | 'remove',
  keys: string[],
) {
  if (keys.length === 0) throw new Error(`Name the keys.\n${USAGE}`)
  const result = await client.setLocalOnly({ mode, keys }).catch((error) => {
    if (error instanceof LocalnessError && error.code === 'bad-request') {
      throw new Error(
        `The server rejected the keys${error.serverMessage ? ` (${error.serverMessage})` : ''}; a key already on the remote project cannot be local-only.`,
      )
    }
    if (error instanceof LocalnessError && error.code === 'not-found') {
      throw new Error(UNSUPPORTED)
    }
    throw error
  })
  if (values.json) {
    io.stdout(`${JSON.stringify({ config, mode, keys, ...result }, null, 2)}\n`)
  } else {
    io.stdout(
      mode === 'add'
        ? `${plural(result.added, 'key')} added to local-only.\n`
        : `${plural(result.removed, 'key')} removed from local-only.\n`,
    )
  }
  return 0
}

function chooseKeys(values: CliValues, candidates: string[]) {
  const flags = [values.keys, values.except, values.none].filter(
    (flag) => flag !== undefined,
  )
  if (flags.length > 1) {
    throw new Error('Pass only one of --keys, --except and --none.')
  }
  if (values.none) return []
  if (flags.length === 0) return candidates
  const named = list(values.keys ?? values.except)
  if (!named) throw new Error('--keys and --except need key names.')
  const unknown = named.filter((key) => !candidates.includes(key))
  if (unknown.length > 0) {
    throw new Error(
      `Not only in the locale files: ${unknown.join(', ')}; "localness local-only adopt --dry-run" lists the candidates.`,
    )
  }
  return values.keys !== undefined
    ? named
    : candidates.filter((key) => !named.includes(key))
}

async function adopt(
  io: CliIo,
  values: CliValues,
  client: LocalnessClient,
  loaded: LoadedConfig,
  config: string,
) {
  const comparison = await compareLocaleFiles(loaded, client)
  if (!comparison.localOnly.supported) throw new Error(UNSUPPORTED)
  const keys = chooseKeys(values, localAddedKeys(comparison.entries))
  const groups = groupKeys(comparison.entries, keys)
  const remoteEmpty = remoteIsEmpty(comparison)
  const write = values.yes === true && values['dry-run'] !== true
  const result = write
    ? await client.setLocalOnly({ mode: 'add', keys, adopt: true })
    : null
  const adoptedAt = result?.adoptedAt ?? comparison.localOnly.adoptedAt
  if (values.json) {
    io.stdout(
      `${JSON.stringify(
        {
          config,
          adoptedAt,
          [write ? 'added' : 'wouldAdd']: keys,
          groups,
          remoteEmpty,
        },
        null,
        2,
      )}\n`,
    )
    return 0
  }
  if (keys.length === 0) {
    io.stdout(
      `${write ? 'Marked' : 'Would mark'} the project adopted with no local-only keys; every local key is pushed normally.\n`,
    )
  } else {
    io.stdout(
      `${write ? 'Added' : 'Would add'} ${plural(keys.length, 'key')} as local-only (never pushed unless named):\n`,
    )
    for (const group of groups) {
      io.stdout(
        `  ${group.dir ?? '(no directory)'} ${group.prefix}*: ${group.count} (${group.samples.join(', ')})\n`,
      )
    }
  }
  io.stdout(
    remoteEmpty
      ? 'The remote project has no keys: "--none" (push everything) usually fits.\n'
      : 'The remote project already has keys: freezing the local ones usually fits.\n',
  )
  if (!write) {
    io.stdout(
      values['dry-run']
        ? 'Dry run: nothing written.\n'
        : 'Nothing written; pass --yes to apply.\n',
    )
  }
  return 0
}

export async function runLocalOnly(
  io: CliIo,
  values: CliValues,
  [action = 'list', ...args]: string[],
) {
  const { client, loaded } = await loadProject(io, values)
  const config = configField(io, loaded)
  switch (action) {
    case 'list':
      return showList(io, values, client, config)
    case 'add':
    case 'remove':
      return change(io, values, client, config, action, args)
    case 'adopt':
      if (args.length > 0) throw new Error(`Unexpected argument: ${args[0]}`)
      return adopt(io, values, client, loaded, config)
    default:
      throw new Error(`Unknown local-only action: ${action}.\n${USAGE}`)
  }
}
