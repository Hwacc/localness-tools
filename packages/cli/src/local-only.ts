import { readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { LocalnessError, type LocalnessClient } from '@localness/sdk'
import {
  adoptGroupId,
  prepareStateDir,
  readJson,
  reviewPaths,
  writeJson,
  type AdoptGroup,
  type AdoptSelection,
} from '@localness/sdk/review'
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
  localness local-only [list] [--full] [--json]
  localness local-only add <key...>
  localness local-only remove <key...>
  localness local-only adopt [--dry-run] [--yes] [--json]
      [--none | --from-review <id> | --keys a,b | --keys-file <file>
       | --groups g1,g2 --except-groups g3 --except a,b --except-file <file>]`

const SAMPLES = 3
const SHOWN_GROUPS = 20
const UNSUPPORTED = 'This Localness server does not support local-only keys.'

/** Keys the project lacks that the locale files have, grouped by directory and leading key segment. */
export function adoptCandidates(entries: readonly DiffEntry[]) {
  const groups = new Map<string, AdoptGroup>()
  const owner = new Map<string, AdoptGroup>()
  for (const entry of entries) {
    if (entry.kind !== 'local-added' || entry.onPlatform) continue
    if (owner.has(entry.key)) continue
    const dir = entry.dirs[0] ?? entry.target.dir
    const prefix = /^[^._-]+/.exec(entry.key)?.[0] ?? entry.key
    const id = adoptGroupId(dir, prefix)
    const group = groups.get(id) ?? { id, dir, prefix, keys: [] }
    group.keys.push(entry.key)
    groups.set(id, group)
    owner.set(entry.key, group)
  }
  const sorted = [...groups.values()].sort(
    (a, b) => b.keys.length - a.keys.length || a.id.localeCompare(b.id),
  )
  for (const group of sorted) group.keys.sort()
  return {
    groups: sorted,
    keys: [...owner.keys()].sort(),
  }
}

export function remoteIsEmpty(comparison: Comparison) {
  return Object.values(comparison.platform.texts).every(
    (texts) => Object.keys(texts).length === 0,
  )
}

/** Stops `push` and `sync` on a project whose first push still has to be chosen. */
export function requireAdopted(comparison: Comparison) {
  const { supported, adoptedAt } = comparison.localOnly
  if (!supported || adoptedAt !== null) return
  const count = adoptCandidates(comparison.entries).keys.length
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
    const { keys, ...rest } = state
    io.stdout(
      `${JSON.stringify(
        {
          config,
          ...rest,
          count: keys.length,
          ...(values.full ? { keys } : {}),
        },
        null,
        2,
      )}\n`,
    )
    return 0
  }
  io.stdout(
    state.adoptedAt
      ? `Adopted ${state.adoptedAt}.\n`
      : 'Not adopted yet: "localness local-only adopt" makes the choice.\n',
  )
  io.stdout(`${plural(state.keys.length, 'local-only key')}.\n`)
  if (values.full) {
    for (const key of state.keys) io.stdout(`  ${key}\n`)
  } else if (state.keys.length > 0) {
    io.stdout('Pass --full to list them.\n')
  }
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

/** Key names, one per line or as a JSON array. */
async function readKeyFile(io: CliIo, path: string) {
  const source = (await readFile(resolve(io.cwd, path), 'utf8')).trim()
  const names: unknown = source.startsWith('[')
    ? JSON.parse(source)
    : source.split(/\r?\n/)
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
    throw new Error(`${path} must list key names.`)
  }
  return names.map((name: string) => name.trim()).filter(Boolean)
}

async function namedKeys(
  io: CliIo,
  inline: string | undefined,
  file: string | undefined,
) {
  const found = [
    ...(list(inline) ?? []),
    ...(file === undefined ? [] : await readKeyFile(io, file)),
  ]
  return inline === undefined && file === undefined ? undefined : found
}

function requireKnown(what: string, names: string[], known: Set<string>) {
  const unknown = names.filter((name) => !known.has(name))
  if (unknown.length > 0) {
    throw new Error(
      `${what}: ${unknown.slice(0, 10).join(', ')}${unknown.length > 10 ? ` and ${unknown.length - 10} more` : ''}; "localness local-only adopt --dry-run" lists the candidates.`,
    )
  }
}

async function chooseKeys(
  io: CliIo,
  values: CliValues,
  loaded: LoadedConfig,
  candidates: ReturnType<typeof adoptCandidates>,
) {
  const only = await namedKeys(io, values.keys, values['keys-file'])
  const except = await namedKeys(io, values.except, values['except-file'])
  const groups = list(values.groups)
  const exceptGroups = list(values['except-groups'])
  const refine = [except, groups, exceptGroups].some((flag) => flag)
  const modes = [
    values.none,
    values['from-review'],
    only,
    refine || undefined,
  ].filter((mode) => mode !== undefined)
  if (modes.length > 1) {
    throw new Error(
      'Pass one of --none, --from-review, --keys/--keys-file, or a mix of --groups, --except-groups, --except and --except-file.',
    )
  }
  const all = new Set(candidates.keys)
  if (values.none) return { keys: [], skipped: 0 }
  if (values['from-review'] !== undefined) {
    const saved = await readJson<AdoptSelection>(
      reviewPaths(loaded.root, values['from-review']).selection,
    )
    if (!saved) {
      throw new Error(
        `No approved adoption for review ${values['from-review']}; run "localness review start --kind adopt".`,
      )
    }
    const keys = saved.none ? [] : saved.keys.filter((key) => all.has(key))
    return { keys, skipped: saved.none ? 0 : saved.keys.length - keys.length }
  }
  if (only) {
    requireKnown('Not only in the locale files', only, all)
    return { keys: [...new Set(only)].sort(), skipped: 0 }
  }
  const known = new Set(candidates.groups.map((group) => group.id))
  requireKnown(
    'Unknown group',
    [...(groups ?? []), ...(exceptGroups ?? [])],
    known,
  )
  requireKnown('Not only in the locale files', except ?? [], all)
  const taken = new Set(groups)
  const dropped = new Set(exceptGroups)
  const skip = new Set(except)
  const keys = candidates.groups
    .filter(
      (group) => (!groups || taken.has(group.id)) && !dropped.has(group.id),
    )
    .flatMap((group) => group.keys)
    .filter((key) => !skip.has(key))
    .sort()
  return { keys, skipped: 0 }
}

/** The groups of `keys` only, largest first, cut to what fits an agent's context. */
function summarize(groups: readonly AdoptGroup[], keys: readonly string[]) {
  const chosen = new Set(keys)
  const found = groups
    .map((group) => ({
      group,
      keys: group.keys.filter((key) => chosen.has(key)),
    }))
    .filter((item) => item.keys.length > 0)
    .sort(
      (a, b) =>
        b.keys.length - a.keys.length || a.group.id.localeCompare(b.group.id),
    )
  return {
    groups: found.slice(0, SHOWN_GROUPS).map(({ group, keys: inGroup }) => ({
      id: group.id,
      dir: group.dir,
      prefix: group.prefix,
      count: inGroup.length,
      samples: inGroup.slice(0, SAMPLES),
    })),
    groupsTruncated: Math.max(found.length - SHOWN_GROUPS, 0),
  }
}

async function writeCandidateList(
  io: CliIo,
  loaded: LoadedConfig,
  candidates: ReturnType<typeof adoptCandidates>,
  remoteEmpty: boolean,
) {
  const now = new Date()
  const dir = await prepareStateDir(loaded.root, 'local-only', now.getTime())
  const path = join(
    dir,
    `adopt-${now.toISOString().replace(/[:.]/g, '-')}.json`,
  )
  await writeJson(path, {
    createdAt: now.toISOString(),
    remoteEmpty,
    count: candidates.keys.length,
    groups: candidates.groups.map((group) => ({
      ...group,
      count: group.keys.length,
    })),
  })
  return relative(io.cwd, path).split(sep).join('/')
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
  const candidates = adoptCandidates(comparison.entries)
  const { keys, skipped } = await chooseKeys(io, values, loaded, candidates)
  const remoteEmpty = remoteIsEmpty(comparison)
  const write = values.yes === true && values['dry-run'] !== true
  const result = write
    ? await client.setLocalOnly({ mode: 'add', keys, adopt: true })
    : null
  const adoptedAt = result?.adoptedAt ?? comparison.localOnly.adoptedAt
  const summary = summarize(candidates.groups, keys)
  const listPath = await writeCandidateList(io, loaded, candidates, remoteEmpty)
  if (values.json) {
    io.stdout(
      `${JSON.stringify(
        {
          config,
          adoptedAt,
          written: write,
          count: keys.length,
          ...(skipped > 0 ? { skipped } : {}),
          remoteEmpty,
          ...summary,
          listPath,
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
    for (const group of summary.groups) {
      io.stdout(`  ${group.id}: ${group.count} (${group.samples.join(', ')})\n`)
    }
    if (summary.groupsTruncated > 0) {
      io.stdout(`  and ${plural(summary.groupsTruncated, 'more group')}\n`)
    }
  }
  if (skipped > 0) {
    io.stdout(
      `Skipped ${plural(skipped, 'key')} that are no longer local-only candidates.\n`,
    )
  }
  io.stdout(`All candidates, by group: ${listPath}\n`)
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
